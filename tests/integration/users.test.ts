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
import * as globalRole from '../../src/database/migrations/20261115000000_add_super_admin_role';
import { AuthService } from '../../src/modules/auth/auth.service';
import type { UserRole } from '../../src/modules/auth/roles';
import { verifyPassword } from '../../src/modules/auth/password';
import { UsersService } from '../../src/modules/users/users.service';
import { UsersRepository } from '../../src/modules/users/users.repository';
import { ShipmentsService } from '../../src/modules/shipments/shipments.service';
import { ShipmentLegsService } from '../../src/modules/shipment-legs/shipment-legs.service';
import { CarriersService } from '../../src/modules/carriers/carriers.service';
import { LocationsService } from '../../src/modules/locations/locations.service';
import { ReferenceCache } from '../../src/cache/reference-cache';
import type { PublishShipmentUpdate } from '../../src/modules/shipments/shipment-updates';
import { MemoryReferenceStore } from '../helpers/reference-store';
import { captureLogs } from '../helpers/log-capture';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
const password = '  initial password with spaces  ';
type Actor = { id: string; token: string; organizationId: string };

describe.skipIf(!databaseUrl)('user administration and global organization access', { timeout: 20000 }, () => {
  let db: Knex;
  let app: ReturnType<typeof createApp>;
  let global: Actor, admin: Actor, otherAdmin: Actor, dispatcher: Actor, customer: Actor;
  let origin: string, destination: string, ownLocation: string;
  const schema = `users_test_${randomUUID().replaceAll('-', '')}`;
  const logs = captureLogs();
  const repository = new UsersRepository();
  const store = new MemoryReferenceStore();
  const cache = new ReferenceCache(store, { namespace: schema, ttlSeconds: 300, timeoutMs: 200 }, logs.logger);
  const publish = vi.fn<PublishShipmentUpdate>();

  async function actor(organizationId: string, role: UserRole): Promise<Actor> {
    const [user] = await db('users').insert({ organization_id: organizationId,
      email: `${randomUUID()}@example.com`, password_hash: 'test-only-hash',
      first_name: 'Test', last_name: 'User', role }).returning('id');
    const familyId = randomUUID();
    await db('refresh_tokens').insert({ user_id: user.id, family_id: familyId,
      token_hash: randomBytes(32).toString('hex'), expires_at: new Date(Date.now() + 3_600_000) });
    return { id: user.id, organizationId, token: jwt.sign({ sub: user.id, organizationId, role,
      sid: familyId, token_use: 'access', jti: randomUUID() }, secret,
    { algorithm: 'HS256', issuer: 'mtms', audience: 'mtms-api', expiresIn: 900 }) };
  }

  const create = (input: Record<string, unknown> = {}, user = admin) => request(app).post('/api/v1/users')
    .auth(user.token, { type: 'bearer' }).send({ email: 'new@example.com', password,
      firstName: ' New ', lastName: ' User ', role: 'customer', ...input });
  const list = (user = admin, query = '') => request(app).get(`/api/v1/users${query}`)
    .auth(user.token, { type: 'bearer' });

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.pathname.endsWith('_test')
      || url.searchParams.has('host') || url.searchParams.has('hostaddr')) {
      throw new Error('Integration tests require a local dedicated database ending in _test.');
    }
    db = knex({ ...createDatabaseConfig(parseEnv({ NODE_ENV: 'test', APP_ENV: 'local',
      DATABASE_URL: databaseUrl!, REDIS_URL: 'redis://localhost:6379' })), searchPath: [schema] });
    await db.schema.createSchema(schema);
    await db.transaction(async (trx) => {
      for (const migration of [organizations, users, carriers, locations, shipments, legs, events, tokens, globalRole]) {
        await migration.up(trx);
      }
    });
    app = createApp(logs.logger, async () => true, { service: new AuthService(db, secret), secureCookie: false }, {
      users: new UsersService(db, repository), shipments: new ShipmentsService(db, publish),
      shipmentLegs: new ShipmentLegsService(db, publish), carriers: new CarriersService(db, cache),
      locations: new LocationsService(db, cache),
    });
  });

  beforeEach(async () => {
    store.entries.clear();
    publish.mockClear();
    for (const table of ['shipment_events', 'shipment_legs', 'shipments', 'carriers', 'locations',
      'refresh_tokens', 'users', 'organizations']) await db(table).delete();
    const owners = await db('organizations').insert([{ name: 'Company A' }, { name: 'Company B' }]).returning('id');
    global = await actor(owners[0].id, 'super_admin');
    admin = await actor(owners[0].id, 'admin');
    otherAdmin = await actor(owners[1].id, 'admin');
    dispatcher = await actor(owners[0].id, 'dispatcher');
    customer = await actor(owners[0].id, 'customer');
    const points = await db('locations').insert([otherAdmin.organizationId, otherAdmin.organizationId, admin.organizationId]
      .map((organization_id, i) => ({ organization_id, name: `Point ${i}`, type: 'WAREHOUSE',
        country_code: 'MD', latitude: 47, longitude: 29 }))).returning('id');
    [origin, destination, ownLocation] = points.map((point) => point.id);
  });

  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it.each(['admin', 'dispatcher', 'customer'])('lets company administrators create an own-company %s', async (role) => {
    const result = await create({ role, email: ' NEW@Example.com ', organizationId: admin.organizationId })
      .expect(201).expect('Cache-Control', 'no-store');
    const user = result.body.data.user;
    expect(user).toMatchObject({ role, organizationId: admin.organizationId, email: 'new@example.com',
      firstName: 'New', lastName: 'User', createdAt: expect.any(String), updatedAt: expect.any(String) });
    const saved = await db('users').where({ id: user.id }).first();
    expect(await verifyPassword(password, saved.password_hash)).toBe(true);
    expect(JSON.stringify(result.body)).not.toMatch(/password|scrypt/);
    expect(logs.output()).not.toContain(password);
    expect(logs.output()).not.toContain(saved.password_hash);
  });

  it('allows global administrators to create users in any company, including global administrators', async () => {
    const created = await create({ organizationId: otherAdmin.organizationId, role: 'super_admin' }, global).expect(201);
    expect(created.body.data.user).toMatchObject({ role: 'super_admin', organizationId: otherAdmin.organizationId });
    const login = await request(app).post('/api/v1/auth/login')
      .send({ email: 'new@example.com', password }).expect(200);
    await request(app).get('/api/v1/users').auth(login.body.data.accessToken, { type: 'bearer' }).expect(200);
    await request(app).get('/api/v1/users/me').auth(login.body.data.accessToken, { type: 'bearer' }).expect(200);
  });

  it('rejects cross-company creation, global role escalation and cross-company listing for company admins', async () => {
    await create({ organizationId: otherAdmin.organizationId }).expect(403);
    await create({ role: 'super_admin' }).expect(403);
    await list(admin, `?organizationId=${otherAdmin.organizationId}`).expect(403);
    expect(await db('users')).toHaveLength(5);
  });

  it('scopes company users and totals while providing global lists and organization filters', async () => {
    expect((await list().expect(200)).body.data.pagination.total).toBe(4);
    expect((await list(otherAdmin).expect(200)).body.data.users.map((user: { id: string }) => user.id)).toEqual([otherAdmin.id]);
    expect((await list(global).expect(200)).body.data.pagination.total).toBe(5);
    const selected = await list(global, `?organizationId=${otherAdmin.organizationId}`).expect(200);
    expect(selected.body.data.pagination.total).toBe(1);
    expect(selected.body.data.users[0].id).toBe(otherAdmin.id);
    const filtered = await list(global, '?role=admin').expect(200);
    expect(filtered.body.data.pagination.total).toBe(2);
    const email = (await db('users').where({ id: customer.id }).first()).email;
    expect((await list(global, `?email=${email.toUpperCase()}`).expect(200)).body.data.users[0].id).toBe(customer.id);
  });

  it('paginates without losing rows and never selects password hashes for management responses', async () => {
    const ids: string[] = [];
    for (const page of [1, 2, 3]) {
      const response = await list(global, `?pageSize=2&page=${page}`).expect(200);
      expect(response.body.data.pagination).toEqual({ page, pageSize: 2, total: 5, totalPages: 3 });
      ids.push(...response.body.data.users.map((user: { id: string }) => user.id));
      expect(JSON.stringify(response.body)).not.toMatch(/password|scrypt/);
    }
    expect(new Set(ids).size).toBe(5);
    expect((await list(global, '?page=100').expect(200)).body.data.users).toEqual([]);
  });

  it.each(['dispatcher', 'customer'] as const)('forbids %s user administration regardless of supplied roles', async (role) => {
    const user = role === 'dispatcher' ? dispatcher : customer;
    await list(user).set('X-Role', 'super_admin').expect(403);
    await create({ role: 'super_admin', organizationId: otherAdmin.organizationId }, user).expect(403);
  });

  it('requires authentication and rejects revoked sessions on management endpoints', async () => {
    await request(app).get('/api/v1/users').expect(401);
    await request(app).post('/api/v1/users').send({}).expect(401);
    await db('refresh_tokens').where({ user_id: global.id }).update({ revoked_at: new Date() });
    await list(global).expect(401);
    await create({}, global).expect(401);
  });

  it('uses current database roles even with an old global administrator token', async () => {
    await db('users').where({ id: global.id }).update({ role: 'admin' });
    expect((await list(global).expect(200)).body.data.pagination.total).toBe(4);
    await create({ role: 'super_admin' }, global).expect(403);
    await create({ organizationId: otherAdmin.organizationId }, global).expect(403);
  });

  it('returns 404 for a missing target company and 409 for email conflicts across companies', async () => {
    await create({ organizationId: randomUUID() }, global).expect(404);
    await create().expect(201);
    await create({ email: 'NEW@example.com', organizationId: otherAdmin.organizationId }, global).expect(409);
    expect(await db('users').whereRaw('lower(email) = ?', ['new@example.com'])).toHaveLength(1);
  });

  it('serializes concurrent duplicate emails through the database unique index', async () => {
    const results = await Promise.all([create(), create({ email: 'NEW@example.com' })]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await db('users').where({ email: 'new@example.com' })).toHaveLength(1);
  });

  it('rolls back an inserted user if the transaction fails', async () => {
    const insert = repository.insert.bind(repository);
    vi.spyOn(repository, 'insert').mockImplementationOnce(async (trx, user) => {
      await insert(trx, user);
      throw new Error('private database error');
    });
    const response = await create().expect(500);
    expect(await db('users').where({ email: 'new@example.com' })).toHaveLength(0);
    expect(JSON.stringify(response.body) + logs.output()).not.toContain('private database error');
  });

  it.each([{ password: 'short' }, { password: ' '.repeat(12) }, { password: 'x'.repeat(129) },
    { email: 'invalid' }, { firstName: '' }, { lastName: ' '.repeat(2) }, { role: 'owner' },
    { organizationId: null }, { id: randomUUID() }, { passwordHash: 'client-hash' }])('validates create input (%j)', async (input) => {
    await create(input).expect(400);
    expect(await db('users')).toHaveLength(5);
  });

  it.each(['page=0', 'pageSize=101', 'page=1&page=2', 'role=owner', 'email=invalid',
    'organizationId=bad', 'unknown=1'])('validates list input (%s)', async (query) => {
    await list(global, `?${query}`).expect(400);
  });

  it('provides global shipment/leg access and publishes mutations for the resource owner', async () => {
    const created = await request(app).post('/api/v1/shipments').auth(global.token, { type: 'bearer' })
      .send({ organizationId: otherAdmin.organizationId, referenceNumber: 'GLOBAL',
        originLocationId: origin, destinationLocationId: destination }).expect(201);
    const shipmentId = created.body.data.shipment.id;
    expect(created.body.data.shipment).toMatchObject({ organizationId: otherAdmin.organizationId, createdBy: global.id });
    expect((await request(app).get('/api/v1/shipments').auth(global.token, { type: 'bearer' }).expect(200))
      .body.data.pagination.total).toBe(1);
    expect((await request(app).get(`/api/v1/shipments?organizationId=${admin.organizationId}`)
      .auth(global.token, { type: 'bearer' }).expect(200)).body.data.shipments).toEqual([]);
    await request(app).get(`/api/v1/shipments/${shipmentId}`).auth(admin.token, { type: 'bearer' }).expect(404);
    await request(app).patch(`/api/v1/shipments/${shipmentId}`).auth(global.token, { type: 'bearer' })
      .send({ description: 'Global edit' }).expect(200);
    const added = await request(app).post(`/api/v1/shipments/${shipmentId}/legs`).auth(global.token, { type: 'bearer' })
      .send({ sequence: 1, transportMode: 'ROAD', originLocationId: origin, destinationLocationId: destination }).expect(201);
    const legId = added.body.data.leg.id;
    await request(app).get(`/api/v1/legs/${legId}`).auth(global.token, { type: 'bearer' }).expect(200);
    await request(app).get(`/api/v1/shipments/${shipmentId}/legs`).auth(global.token, { type: 'bearer' }).expect(200);
    await request(app).post(`/api/v1/legs/${legId}/events`).auth(global.token, { type: 'bearer' })
      .send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY' } }).expect(201);
    await request(app).patch(`/api/v1/legs/${legId}`).auth(global.token, { type: 'bearer' })
      .send({ status: 'IN_PROGRESS' }).expect(200);
    await request(app).get(`/api/v1/shipments/${shipmentId}/events`).auth(global.token, { type: 'bearer' }).expect(200);
    await request(app).patch(`/api/v1/legs/${legId}`).auth(admin.token, { type: 'bearer' }).send({ status: 'COMPLETED' }).expect(404);
    // Global permission does not mix another company's locations into this shipment.
    await request(app).patch(`/api/v1/legs/${legId}`).auth(global.token, { type: 'bearer' })
      .send({ originLocationId: ownLocation }).expect(404);
    expect(publish.mock.calls.length).toBeGreaterThan(0);
    expect(publish.mock.calls.every(([update]) => update.organizationId === otherAdmin.organizationId)).toBe(true);
  });

  it.each(['locations', 'carriers'])('provides global %s lists and invalidates the target company cache on creation', async (resource) => {
    const path = `/api/v1/${resource}`;
    const get = (user: Actor, query = '') => request(app).get(path + query).auth(user.token, { type: 'bearer' }).expect(200);
    const initial = (await get(otherAdmin)).body.data.pagination.total;
    await get(admin);
    const body = resource === 'carriers' ? { name: 'Global carrier', transportMode: 'ROAD' }
      : { name: 'Global location', type: 'CITY', countryCode: 'MD', latitude: 47, longitude: 29 };
    await request(app).post(path).auth(global.token, { type: 'bearer' })
      .send({ ...body, organizationId: otherAdmin.organizationId }).expect(201);
    expect((await get(otherAdmin)).body.data.pagination.total).toBe(initial + 1);
    const all = await get(global);
    const selected = await get(global, `?organizationId=${otherAdmin.organizationId}`);
    expect(selected.body.data.pagination.total).toBe(initial + 1);
    expect(all.body.data.pagination.total).toBe(resource === 'carriers' ? 1 : 4);
    await request(app).post(path).auth(global.token, { type: 'bearer' })
      .send({ ...body, organizationId: randomUUID() }).expect(404);
    await request(app).post(path).auth(admin.token, { type: 'bearer' })
      .send({ ...body, organizationId: otherAdmin.organizationId }).expect(400);
  });
});
