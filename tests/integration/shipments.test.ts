import knex, { type Knex } from 'knex';
import { randomBytes, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { parseEnv } from '../../src/config/env-schema';
import { createDatabaseConfig } from '../../src/database/config';
import * as organizations from '../../src/database/migrations/20261114000000_create_organizations';
import * as users from '../../src/database/migrations/20261114000001_create_users';
import * as carriers from '../../src/database/migrations/20261114000002_create_carriers';
import * as locations from '../../src/database/migrations/20261114000003_create_locations';
import * as shipments from '../../src/database/migrations/20261114000004_create_shipments';
import * as legs from '../../src/database/migrations/20261114000005_create_shipment_legs';
import * as events from '../../src/database/migrations/20261114000006_create_shipment_events';
import * as tokens from '../../src/database/migrations/20261114000009_create_refresh_tokens';
import { AuthService } from '../../src/modules/auth/auth.service';
import { ShipmentsService } from '../../src/modules/shipments/shipments.service';
import { LocationsService } from '../../src/modules/locations/locations.service';
import * as repository from '../../src/modules/shipments/shipments.repository';
import { captureLogs } from '../helpers/log-capture';
import type { PublishShipmentUpdate } from '../../src/modules/shipments/shipment-updates';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
type Actor = { id: string; organizationId: string; token: string };

describe.skipIf(!databaseUrl)('shipments API with PostgreSQL', () => {
  let db: Knex;
  let app: ReturnType<typeof createApp>;
  let admin: Actor, dispatcher: Actor, customer: Actor, otherAdmin: Actor;
  let origin: string, destination: string, foreignLocation: string;
  const publish = vi.fn<PublishShipmentUpdate>();
  const schema = `shipments_test_${randomUUID().replaceAll('-', '')}`;

  async function actor(organizationId: string, role: 'admin' | 'dispatcher' | 'customer'): Promise<Actor> {
    const [user] = await db('users').insert({
      organization_id: organizationId, email: `${randomUUID()}@example.com`,
      password_hash: 'test-only-hash', first_name: 'Test', last_name: 'User', role,
    }).returning('id');
    const familyId = randomUUID();
    await db('refresh_tokens').insert({
      user_id: user.id, family_id: familyId, token_hash: randomBytes(32).toString('hex'),
      expires_at: new Date(Date.now() + 3_600_000),
    });
    const token = jwt.sign({
      sub: user.id, organizationId, role, sid: familyId, token_use: 'access', jti: randomUUID(),
    }, secret, { algorithm: 'HS256', issuer: 'mtms', audience: 'mtms-api', expiresIn: 900 });
    return { id: user.id, organizationId, token };
  }

  function create(user = admin, overrides: Record<string, unknown> = {}) {
    return request(app).post('/api/v1/shipments').auth(user.token, { type: 'bearer' }).send({
      referenceNumber: 'SHP-001', originLocationId: origin, destinationLocationId: destination, ...overrides,
    });
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !url.pathname.endsWith('_test') || url.searchParams.has('host') || url.searchParams.has('hostaddr')) {
      throw new Error('Integration tests require a local dedicated database ending in _test.');
    }
    const env = parseEnv({ NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: databaseUrl!,
      REDIS_URL: 'redis://localhost:6379' });
    db = knex({ ...createDatabaseConfig(env), searchPath: [schema] });
    await db.schema.createSchema(schema);
    await db.transaction(async (trx) => {
      for (const migration of [organizations, users, carriers, locations, shipments, legs, events, tokens]) {
        await migration.up(trx);
      }
    });
    const owners = await db('organizations').insert([{ name: 'Owner A' }, { name: 'Owner B' }]).returning('id');
    admin = await actor(owners[0].id, 'admin');
    dispatcher = await actor(owners[0].id, 'dispatcher');
    customer = await actor(owners[0].id, 'customer');
    otherAdmin = await actor(owners[1].id, 'admin');
    const points = await db('locations').insert([null, admin.organizationId, otherAdmin.organizationId]
      .map((organization_id, i) => ({
        organization_id, name: `Point ${i}`, type: 'WAREHOUSE', country_code: 'MD', latitude: 47, longitude: 29,
      }))).returning('id');
    [origin, destination, foreignLocation] = points.map((point) => point.id);
    app = createApp(captureLogs().logger, async () => true, {
      service: new AuthService(db, secret), secureCookie: false,
    }, { shipments: new ShipmentsService(db, publish), locations: new LocationsService(db) });
  });

  beforeEach(async () => {
    publish.mockReset();
    await db('shipment_events').delete();
    await db('shipments').delete();
  });
  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it('creates a draft and its event using the authenticated organization and creator', async () => {
    const response = await create(admin, { referenceNumber: ' SHP-001 ', description: ' Freight ' }).expect(201);
    const shipment = response.body.data.shipment;
    expect(shipment).toMatchObject({ organizationId: admin.organizationId, createdBy: admin.id,
      referenceNumber: 'SHP-001', status: 'DRAFT', description: 'Freight',
      originLocationId: origin, destinationLocationId: destination });
    expect(response.headers.location).toBe(`/api/v1/shipments/${shipment.id}`);
    expect(new Date(shipment.createdAt).toISOString()).toBe(shipment.createdAt);
    expect(await db('shipment_events').where({ shipment_id: shipment.id })).toMatchObject([
      { event_type: 'SHIPMENT_CREATED', created_by: admin.id, metadata: {} },
    ]);
    const detail = await request(app).get(response.headers.location!)
      .auth(customer.token, { type: 'bearer' }).expect(200);
    expect(detail.body.data.shipment).toEqual(shipment);
  });

  it('allows dispatchers to create and forbids customers', async () => {
    await create(dispatcher).expect(201);
    await create(customer, { referenceNumber: 'CUSTOMER' }).expect(403);
    expect(await db('shipments')).toHaveLength(1);
  });

  it('creates two locations through the API and uses them for a new shipment', async () => {
    const ids: string[] = [];
    for (const name of ['Origin', 'Destination']) {
      const response = await request(app).post('/api/v1/locations')
        .auth(admin.token, { type: 'bearer' }).send({
          name, type: 'WAREHOUSE', countryCode: 'MD', latitude: 47, longitude: 29,
        }).expect(201);
      ids.push(response.body.data.location.id);
    }
    const response = await create(admin, { originLocationId: ids[0], destinationLocationId: ids[1] }).expect(201);
    const shipment = response.body.data.shipment;
    await request(app).get(`/api/v1/shipments/${shipment.id}`)
      .auth(customer.token, { type: 'bearer' }).expect(200);
    expect(shipment.originLocationId).toBe(ids[0]);
    expect(shipment.destinationLocationId).toBe(ids[1]);
  });

  it('requires authentication for every endpoint', async () => {
    await request(app).get('/api/v1/shipments').expect(401);
    await request(app).get(`/api/v1/shipments/${randomUUID()}`).expect(401);
    await request(app).post('/api/v1/shipments').send({}).expect(401);
  });

  it('hides foreign shipments and scopes duplicate references to an organization', async () => {
    const own = await create().expect(201);
    await create().expect(409);
    await create(otherAdmin, { destinationLocationId: foreignLocation }).expect(201);
    for (const user of [admin, dispatcher, customer]) {
      const list = await request(app).get('/api/v1/shipments').auth(user.token, { type: 'bearer' }).expect(200);
      expect(list.body.data.shipments.map((row: { id: string }) => row.id)).toEqual([own.body.data.shipment.id]);
      expect(list.body.data.pagination).toEqual({ page: 1, pageSize: 20, total: 1, totalPages: 1 });
    }
    for (const id of [own.body.data.shipment.id, randomUUID()]) {
      const response = await request(app).get(`/api/v1/shipments/${id}`)
        .auth(otherAdmin.token, { type: 'bearer' }).expect(404);
      expect(response.body.error.code).toBe('NOT_FOUND');
    }
  });

  it('rejects missing or foreign locations without creating records', async () => {
    for (const id of [randomUUID(), foreignLocation]) {
      await create(admin, { originLocationId: id }).expect(404);
      await create(admin, { destinationLocationId: id }).expect(404);
    }
    expect(await db('shipments')).toHaveLength(0);
    expect(await db('shipment_events')).toHaveLength(0);
  });

  it.each([
    { referenceNumber: ' ' }, { referenceNumber: 'x'.repeat(101) }, { originLocationId: 'invalid' },
    { destinationLocationId: null }, { description: 'x'.repeat(10001) }, { status: 'COMPLETED' },
    { organizationId: randomUUID() }, { createdBy: randomUUID() },
  ])('rejects invalid or server-owned input (%j)', async (body) => {
    await create(admin, body).expect(400);
    expect(await db('shipments')).toHaveLength(0);
  });

  it('paginates deterministically and filters by status and exact reference', async () => {
    const ids: string[] = [];
    for (const referenceNumber of ['SHP-001', 'SHP-002', 'SHP-003']) {
      const response = await create(admin, { referenceNumber }).expect(201);
      ids.push(response.body.data.shipment.id);
    }
    await db('shipments').update({ created_at: new Date('2026-01-01T00:00:00Z') });
    const expectedIds = [...ids].sort().reverse();
    const first = await request(app).get('/api/v1/shipments?pageSize=2')
      .auth(customer.token, { type: 'bearer' }).expect(200);
    const second = await request(app).get('/api/v1/shipments?pageSize=2&page=2')
      .auth(customer.token, { type: 'bearer' }).expect(200);
    expect([...first.body.data.shipments, ...second.body.data.shipments]
      .map((row: { id: string }) => row.id)).toEqual(expectedIds);
    expect(first.body.data.pagination).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    await db('shipments').where({ id: ids[0] }).update({ status: 'PLANNED' });
    const filtered = await request(app).get('/api/v1/shipments?status=PLANNED&referenceNumber=SHP-001')
      .auth(admin.token, { type: 'bearer' }).expect(200);
    expect(filtered.body.data.shipments).toHaveLength(1);
    const empty = await request(app).get('/api/v1/shipments?referenceNumber=SHP')
      .auth(admin.token, { type: 'bearer' }).expect(200);
    expect(empty.body.data.pagination.total).toBe(0);
  });

  it.each(['page=0', 'page=-1', 'page=1.2', 'page=1000001', 'pageSize=101',
    'pageSize=0', 'page=1&page=2', 'status=BAD', 'organizationId=ignored'])('validates filters (%s)', async (query) => {
    await request(app).get(`/api/v1/shipments?${query}`).auth(admin.token, { type: 'bearer' }).expect(400);
  });

  it('rejects invalid resource IDs', async () => {
    await request(app).get('/api/v1/shipments/not-a-uuid').auth(admin.token, { type: 'bearer' }).expect(400);
  });

  it('rolls back the shipment when recording its event fails', async () => {
    vi.spyOn(repository, 'recordShipmentCreated').mockRejectedValueOnce(new Error('Simulated event failure'));
    await create().expect(500);
    expect(await db('shipments')).toHaveLength(0);
    expect(await db('shipment_events')).toHaveLength(0);
    expect(publish).not.toHaveBeenCalled();
  });

  it('publishes creation only after the shipment and history are visible outside the transaction', async () => {
    const committed: Promise<unknown>[] = [];
    publish.mockImplementation((update) => {
      committed.push(db('shipments').where({ id: update.shipmentId }).first());
      committed.push(db('shipment_events').where({ shipment_id: update.shipmentId }).first());
    });
    const response = await create().expect(201);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ event: 'shipment:updated',
      organizationId: admin.organizationId, shipmentId: response.body.data.shipment.id });
    for (const row of await Promise.all(committed)) expect(row).toBeDefined();
  });

  it('handles simultaneous duplicate creation without partial records', async () => {
    const results = await Promise.all([create(), create()]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await db('shipments')).toHaveLength(1);
    expect(await db('shipment_events')).toHaveLength(1);
  });
});
