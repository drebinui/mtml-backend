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
import { ShipmentLegsService } from '../../src/modules/shipment-legs/shipment-legs.service';
import { ShipmentsService } from '../../src/modules/shipments/shipments.service';
import * as repository from '../../src/modules/shipment-legs/shipment-legs.repository';
import * as shipmentRepository from '../../src/modules/shipments/shipments.repository';
import { captureLogs } from '../helpers/log-capture';
import type { PublishShipmentUpdate } from '../../src/modules/shipments/shipment-updates';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
type Actor = { id: string; organizationId: string; token: string };

describe.skipIf(!databaseUrl)('shipment legs API with PostgreSQL', () => {
  let db: Knex;
  let app: ReturnType<typeof createApp>;
  let admin: Actor, dispatcher: Actor, customer: Actor, otherAdmin: Actor;
  let origin: string, destination: string, foreignLocation: string, midpoint: string;
  let roadCarrier: string, airCarrier: string, foreignCarrier: string;
  let shipmentId: string, foreignShipmentId: string;
  const publish = vi.fn<PublishShipmentUpdate>();
  const schema = `legs_test_${randomUUID().replaceAll('-', '')}`;
  const path = (id = shipmentId) => `/api/v1/shipments/${id}/legs`;

  async function actor(organizationId: string, role: 'admin' | 'dispatcher' | 'customer'): Promise<Actor> {
    const [user] = await db('users').insert({
      organization_id: organizationId, email: `${randomUUID()}@example.com`, password_hash: 'test-only-hash',
      first_name: 'Test', last_name: 'User', role,
    }).returning('id');
    const familyId = randomUUID();
    await db('refresh_tokens').insert({
      user_id: user.id, family_id: familyId, token_hash: randomBytes(32).toString('hex'),
      expires_at: new Date(Date.now() + 3_600_000),
    });
    const token = jwt.sign({ sub: user.id, organizationId, role, sid: familyId, token_use: 'access', jti: randomUUID() },
      secret, { algorithm: 'HS256', issuer: 'mtms', audience: 'mtms-api', expiresIn: 900 });
    return { id: user.id, organizationId, token };
  }

  function create(input: Record<string, unknown> = {}, user = admin, parent = shipmentId) {
    return request(app).post(path(parent)).auth(user.token, { type: 'bearer' }).send({
      sequence: 1, transportMode: 'ROAD', originLocationId: origin, destinationLocationId: destination, ...input,
    });
  }

  const plan = () => request(app).patch(`/api/v1/shipments/${shipmentId}`)
    .auth(admin.token, { type: 'bearer' }).send({ status: 'PLANNED' });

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
    const points = await db('locations').insert([null, admin.organizationId, otherAdmin.organizationId, admin.organizationId]
      .map((organization_id, i) => ({ organization_id, name: `Point ${i}`, type: 'WAREHOUSE',
        country_code: 'MD', latitude: 47, longitude: 29 }))).returning('id');
    [origin, destination, foreignLocation, midpoint] = points.map((point) => point.id);
    const providers = await db('carriers').insert([
      { name: 'Own road', transport_mode: 'ROAD', organization_id: admin.organizationId },
      { name: 'Shared air', transport_mode: 'AIR', organization_id: null },
      { name: 'Foreign road', transport_mode: 'ROAD', organization_id: otherAdmin.organizationId },
    ]).returning('id');
    [roadCarrier, airCarrier, foreignCarrier] = providers.map((provider) => provider.id);
    app = createApp(captureLogs().logger, async () => true, {
      service: new AuthService(db, secret), secureCookie: false,
    }, { shipmentLegs: new ShipmentLegsService(db, publish), shipments: new ShipmentsService(db, publish) });
  });

  beforeEach(async () => {
    publish.mockReset();
    await db('shipment_events').delete();
    await db('shipment_legs').delete();
    await db('shipments').delete();
    const parents = await db('shipments').insert([admin, otherAdmin].map((user) => ({
      organization_id: user.organizationId, created_by: user.id, reference_number: 'SHP-001',
      origin_location_id: origin, destination_location_id: user === admin ? destination : foreignLocation,
    }))).returning('id');
    [shipmentId, foreignShipmentId] = parents.map((parent) => parent.id);
  });
  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it('creates a pending leg and linked event with optional fields unset', async () => {
    const response = await create().expect(201).expect('Cache-Control', 'no-store');
    const leg = response.body.data.leg;
    expect(leg).toMatchObject({ shipmentId, sequence: 1, transportMode: 'ROAD', status: 'PENDING',
      originLocationId: origin, destinationLocationId: destination, carrierId: null,
      plannedDepartureAt: null, plannedArrivalAt: null, actualDepartureAt: null, actualArrivalAt: null });
    expect(await db('shipment_events')).toMatchObject([
      { shipment_id: shipmentId, shipment_leg_id: leg.id, event_type: 'LEG_CREATED', created_by: admin.id },
    ]);
    expect((await db('shipments').where({ id: shipmentId }).first()).status).toBe('DRAFT');
  });

  it('gets leg details for all roles and hides foreign legs', async () => {
    const created = await create().expect(201);
    const leg = created.body.data.leg;
    for (const user of [admin, dispatcher, customer]) {
      const response = await request(app).get(`/api/v1/legs/${leg.id}`)
        .auth(user.token, { type: 'bearer' }).expect(200).expect('Cache-Control', 'no-store');
      expect(response.body.data.leg).toEqual(leg);
    }
    await request(app).get(`/api/v1/legs/${leg.id}`).expect(401);
    for (const id of [leg.id, randomUUID()]) {
      await request(app).get(`/api/v1/legs/${id}`).auth(otherAdmin.token, { type: 'bearer' }).expect(404);
    }
    await request(app).get('/api/v1/legs/bad').auth(admin.token, { type: 'bearer' }).expect(400);
  });

  it('patches shipment fields without changing identity, organization or creator', async () => {
    const before = await db('shipments').where({ id: shipmentId }).first();
    const response = await request(app).patch(`/api/v1/shipments/${shipmentId}`)
      .auth(dispatcher.token, { type: 'bearer' }).send({ referenceNumber: ' UPDATED ', description: 'Freight' }).expect(200);
    expect(response.body.data.shipment).toMatchObject({ id: shipmentId, organizationId: admin.organizationId,
      createdBy: admin.id, referenceNumber: 'UPDATED', description: 'Freight', status: 'DRAFT' });
    expect(response.body.data.shipment.createdAt).toBe(before.created_at.toISOString());
    await request(app).patch(`/api/v1/shipments/${shipmentId}`).auth(admin.token, { type: 'bearer' })
      .send({ description: null, destinationLocationId: origin }).expect(200);
    expect((await db('shipments').where({ id: shipmentId }).first()).description).toBeNull();
  });

  it('checks shipment patch roles, tenancy, locations and duplicate references', async () => {
    const update = (id: string, token: string, body: object) => request(app).patch(`/api/v1/shipments/${id}`)
      .auth(token, { type: 'bearer' }).send(body);
    await update(shipmentId, customer.token, { description: 'Denied' }).expect(403);
    await update(shipmentId, otherAdmin.token, { description: 'Denied' }).expect(404);
    await update(randomUUID(), admin.token, { description: 'Denied' }).expect(404);
    await update(shipmentId, admin.token, { destinationLocationId: foreignLocation }).expect(404);
    await update(shipmentId, admin.token, {}).expect(400);
    await update(shipmentId, admin.token, { organizationId: otherAdmin.organizationId }).expect(400);
    const [other] = await db('shipments').insert({ organization_id: admin.organizationId,
      created_by: admin.id, reference_number: 'OTHER', origin_location_id: origin, destination_location_id: destination,
    }).returning('id');
    await create().expect(201);
    await update(shipmentId, admin.token, { referenceNumber: 'OTHER', status: 'PLANNED' }).expect(409);
    expect(await db('shipments').where({ id: shipmentId }).first()).toMatchObject({ reference_number: 'SHP-001', status: 'DRAFT' });
    expect(await db('shipment_events').where({ event_type: 'SHIPMENT_STATUS_CHANGED' })).toHaveLength(0);
    expect(other.id).not.toBe(shipmentId);
  });

  it('patches leg fields and records carrier changes atomically', async () => {
    const created = await create().expect(201);
    const id = created.body.data.leg.id;
    const response = await request(app).patch(`/api/v1/legs/${id}`).auth(dispatcher.token, { type: 'bearer' })
      .send({ sequence: 5, carrierId: roadCarrier, plannedDepartureAt: '2026-12-01T08:00:00Z',
        plannedArrivalAt: '2026-12-01T12:00:00Z' }).expect(200);
    expect(response.body.data.leg).toMatchObject({ id, shipmentId, sequence: 5, carrierId: roadCarrier,
      plannedDepartureAt: '2026-12-01T08:00:00.000Z', status: 'PENDING' });
    const event = await db('shipment_events').where({ event_type: 'CARRIER_ASSIGNED' }).first();
    expect(event).toMatchObject({ shipment_id: shipmentId, shipment_leg_id: id, created_by: dispatcher.id,
      metadata: { from: null, to: roadCarrier } });
    await request(app).patch(`/api/v1/legs/${id}`).auth(admin.token, { type: 'bearer' })
      .send({ carrierId: null, plannedArrivalAt: null }).expect(200);
    expect((await db('shipment_legs').where({ id }).first()).carrier_id).toBeNull();
  });

  it('validates merged dates and carrier mode when partially patching a leg', async () => {
    const created = await create({ carrierId: roadCarrier, plannedDepartureAt: '2026-12-01T08:00:00Z',
      plannedArrivalAt: '2026-12-01T12:00:00Z' }).expect(201);
    const url = `/api/v1/legs/${created.body.data.leg.id}`;
    const update = (input: object) => request(app).patch(url).auth(admin.token, { type: 'bearer' }).send(input);
    await update({ plannedDepartureAt: '2026-12-01T13:00:00Z' }).expect(422);
    await update({ transportMode: 'AIR' }).expect(422);
    await update({ carrierId: foreignCarrier }).expect(404);
    await update({ destinationLocationId: foreignLocation }).expect(404);
    await update({ actualDepartureAt: '2026-12-01T12:00:00Z', actualArrivalAt: '2026-12-01T08:00:00Z' }).expect(422);
    await update({ transportMode: 'AIR', carrierId: airCarrier }).expect(200);
    await update({ shipmentId: foreignShipmentId }).expect(400);
    await update({}).expect(400);
  });

  it('checks leg patch roles, tenancy and duplicate sequences', async () => {
    const first = await create().expect(201);
    await create({ sequence: 2 }).expect(201);
    const url = `/api/v1/legs/${first.body.data.leg.id}`;
    await request(app).patch(url).send({ sequence: 3 }).expect(401);
    await request(app).patch(url).auth(customer.token, { type: 'bearer' }).send({ sequence: 3 }).expect(403);
    await request(app).patch(url).auth(otherAdmin.token, { type: 'bearer' }).send({ sequence: 3 }).expect(404);
    await request(app).patch(url).auth(admin.token, { type: 'bearer' }).send({ sequence: 2, status: 'READY' }).expect(409);
    expect((await db('shipment_legs').where({ id: first.body.data.leg.id }).first()).status).toBe('PENDING');
  });

  it('rolls back a carrier update if its event cannot be recorded', async () => {
    const created = await create().expect(201);
    vi.spyOn(shipmentRepository, 'recordEvent').mockRejectedValueOnce(new Error('Event insert failed'));
    await request(app).patch(`/api/v1/legs/${created.body.data.leg.id}`)
      .auth(admin.token, { type: 'bearer' }).send({ carrierId: roadCarrier }).expect(500);
    expect((await db('shipment_legs').first()).carrier_id).toBeNull();
    expect(await db('shipment_events')).toHaveLength(1);
  });

  it('completes a shipment lifecycle through PATCH and command events', async () => {
    const created = await create().expect(201);
    const id = created.body.data.leg.id;
    const shipmentUrl = `/api/v1/shipments/${shipmentId}`;
    const patchShipment = (status: string) => request(app).patch(shipmentUrl)
      .auth(admin.token, { type: 'bearer' }).send({ status });
    await patchShipment('PLANNED').expect(200);
    await patchShipment('IN_PROGRESS').expect(200);
    await patchShipment('COMPLETED').expect(422);
    for (const status of ['READY', 'IN_PROGRESS', 'COMPLETED']) {
      const response = await request(app).post(`/api/v1/legs/${id}/events`)
        .auth(dispatcher.token, { type: 'bearer' }).send({
          eventType: 'LEG_STATUS_CHANGED', metadata: { status }, description: ' Operational update ',
        }).expect(201);
      expect(response.body.data.event).toMatchObject({ shipmentId, shipmentLegId: id,
        eventType: 'LEG_STATUS_CHANGED', description: 'Operational update', createdBy: dispatcher.id,
        metadata: { to: status } });
    }
    await patchShipment('COMPLETED').expect(200);
    await patchShipment('COMPLETED').expect(200); // Idempotent PATCH adds no extra event.
    const history = await request(app).get(`/api/v1/shipments/${shipmentId}/events`)
      .auth(customer.token, { type: 'bearer' }).expect(200);
    const historyEvents = history.body.data.events;
    expect(historyEvents.map((event: { eventType: string }) => event.eventType).sort())
      .toEqual(['LEG_CREATED', 'SHIPMENT_STATUS_CHANGED', 'SHIPMENT_STATUS_CHANGED',
        'LEG_STATUS_CHANGED', 'LEG_STATUS_CHANGED', 'LEG_STATUS_CHANGED', 'SHIPMENT_STATUS_CHANGED'].sort());
    const order = historyEvents.map((event: { createdAt: string; id: string }) => `${event.createdAt}:${event.id}`);
    expect(order).toEqual([...order].sort());
    await create({ sequence: 2 }).expect(422);
    await request(app).patch(`/api/v1/legs/${id}`).auth(admin.token, { type: 'bearer' })
      .send({ sequence: 2 }).expect(422);
  });

  it.each<[string, string, number]>([
    ['PENDING', 'READY', 200], ['READY', 'IN_PROGRESS', 200], ['IN_PROGRESS', 'COMPLETED', 200],
    ['PENDING', 'CANCELLED', 200], ['READY', 'CANCELLED', 200], ['IN_PROGRESS', 'CANCELLED', 200],
    ['PENDING', 'COMPLETED', 422], ['PENDING', 'IN_PROGRESS', 422], ['READY', 'COMPLETED', 422],
    ['IN_PROGRESS', 'PENDING', 422], ['COMPLETED', 'IN_PROGRESS', 422], ['CANCELLED', 'READY', 422],
    ['COMPLETED', 'CANCELLED', 422], ['CANCELLED', 'PENDING', 422], ['READY', 'READY', 200],
  ])('leg transition %s -> %s returns %s', async (from, to, status) => {
    const created = await create().expect(201);
    const id = created.body.data.leg.id;
    await db('shipment_legs').where({ id }).update({ status: from });
    await request(app).patch(`/api/v1/legs/${id}`).auth(admin.token, { type: 'bearer' }).send({ status: to }).expect(status);
    const current = await db('shipment_legs').where({ id }).first();
    expect(current.status).toBe(status === 200 ? to : from);
    const events = await db('shipment_events').where({ event_type: 'LEG_STATUS_CHANGED' });
    expect(events).toHaveLength(status === 200 && from !== to ? 1 : 0);
  });

  it.each<[string, string, number]>([
    ['DRAFT', 'PLANNED', 200], ['PLANNED', 'IN_PROGRESS', 200],
    ['DRAFT', 'CANCELLED', 200], ['PLANNED', 'CANCELLED', 200], ['IN_PROGRESS', 'CANCELLED', 200],
    ['DRAFT', 'COMPLETED', 422], ['DRAFT', 'IN_PROGRESS', 422], ['IN_PROGRESS', 'DRAFT', 422],
    ['COMPLETED', 'IN_PROGRESS', 422], ['COMPLETED', 'CANCELLED', 422], ['CANCELLED', 'DRAFT', 422],
    ['PLANNED', 'PLANNED', 200],
  ])('shipment transition %s -> %s returns %s', async (from, to, status) => {
    await create().expect(201);
    await db('shipments').where({ id: shipmentId }).update({ status: from });
    await request(app).patch(`/api/v1/shipments/${shipmentId}`).auth(admin.token, { type: 'bearer' })
      .send({ status: to }).expect(status);
    expect((await db('shipments').where({ id: shipmentId }).first()).status).toBe(status === 200 ? to : from);
    expect(await db('shipment_events').where({ event_type: 'SHIPMENT_STATUS_CHANGED' }))
      .toHaveLength(status === 200 && from !== to ? 1 : 0);
  });

  it.each<[string[], number]>([
    [[], 422], [['CANCELLED'], 422], [['PENDING'], 422], [['COMPLETED', 'PENDING'], 422],
    [['COMPLETED'], 200], [['COMPLETED', 'CANCELLED'], 200],
  ])('checks remaining legs before completing a shipment (%j)', async (statuses, status) => {
    for (const [index, legStatus] of statuses.entries()) {
      const created = await create({ sequence: index + 1 }).expect(201);
      await db('shipment_legs').where({ id: created.body.data.leg.id }).update({ status: legStatus });
    }
    await db('shipments').where({ id: shipmentId }).update({ status: 'IN_PROGRESS' });
    await request(app).patch(`/api/v1/shipments/${shipmentId}`).auth(admin.token, { type: 'bearer' })
      .send({ status: 'COMPLETED' }).expect(status);
  });

  it('executes carrier command events and rejects unchanged or invalid commands', async () => {
    const created = await create().expect(201);
    const id = created.body.data.leg.id;
    const post = (input: object) => request(app).post(`/api/v1/legs/${id}/events`)
      .auth(admin.token, { type: 'bearer' }).send(input);
    const assigned = await post({ eventType: 'CARRIER_ASSIGNED', metadata: { carrierId: roadCarrier } }).expect(201);
    expect(assigned.body.data.event).toMatchObject({ shipmentLegId: id, createdBy: admin.id,
      metadata: { from: null, to: roadCarrier } });
    expect((await db('shipment_legs').where({ id }).first()).carrier_id).toBe(roadCarrier);
    await post({ eventType: 'CARRIER_ASSIGNED', metadata: { carrierId: roadCarrier } }).expect(422);
    await post({ eventType: 'CARRIER_ASSIGNED', metadata: { carrierId: airCarrier } }).expect(422);
    await post({ eventType: 'CARRIER_ASSIGNED', metadata: { carrierId: foreignCarrier } }).expect(404);
    await post({ eventType: 'CARRIER_ASSIGNED', metadata: { carrierId: null } }).expect(201);
    await post({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'PENDING' } }).expect(422);
    for (const input of [
      { eventType: 'LEG_CREATED', metadata: {} },
      { eventType: 'SHIPMENT_STATUS_CHANGED', metadata: { status: 'PLANNED' } },
      { eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY', from: 'FAKE' } },
      { eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY' }, createdBy: otherAdmin.id },
      { eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY' }, description: 'x'.repeat(2001) },
    ]) await post(input).expect(400);
    expect(await db('shipment_events')).toHaveLength(3); // Creation, assignment and clearing.
  });

  it('checks authentication, roles and tenancy for leg event commands', async () => {
    const created = await create().expect(201);
    const url = `/api/v1/legs/${created.body.data.leg.id}/events`;
    const input = { eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY' } };
    await request(app).post(url).send(input).expect(401);
    await request(app).post(url).auth(customer.token, { type: 'bearer' }).send(input).expect(403);
    await request(app).post(url).auth(otherAdmin.token, { type: 'bearer' }).send(input).expect(404);
    await request(app).post(`/api/v1/legs/${randomUUID()}/events`)
      .auth(admin.token, { type: 'bearer' }).send(input).expect(404);
    expect(await db('shipment_events')).toHaveLength(1);
  });

  it('rolls back status changes when event persistence fails', async () => {
    const created = await create().expect(201);
    publish.mockClear();
    vi.spyOn(shipmentRepository, 'recordEvent').mockRejectedValueOnce(new Error('Event insert failed'));
    await request(app).post(`/api/v1/legs/${created.body.data.leg.id}/events`)
      .auth(admin.token, { type: 'bearer' }).send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY' } }).expect(500);
    expect((await db('shipment_legs').first()).status).toBe('PENDING');
    vi.mocked(shipmentRepository.recordEvent).mockRejectedValueOnce(new Error('Event insert failed'));
    await request(app).patch(`/api/v1/shipments/${shipmentId}`).auth(admin.token, { type: 'bearer' })
      .send({ status: 'PLANNED', description: 'Must roll back' }).expect(500);
    expect(await db('shipments').where({ id: shipmentId }).first()).toMatchObject({ status: 'DRAFT', description: null });
    expect(await db('shipment_events')).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it('serializes repeated command events and stores only one transition', async () => {
    const created = await create().expect(201);
    const responses = await Promise.all([1, 2].map(() => request(app)
      .post(`/api/v1/legs/${created.body.data.leg.id}/events`).auth(admin.token, { type: 'bearer' })
      .send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'READY' } })));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 422]);
    expect(await db('shipment_events').where({ event_type: 'LEG_STATUS_CHANGED' })).toHaveLength(1);
  });

  it('rolls back the whole patch if the second of two events fails', async () => {
    const created = await create().expect(201);
    publish.mockClear();
    const original = shipmentRepository.recordEvent;
    vi.spyOn(shipmentRepository, 'recordEvent').mockImplementationOnce(original)
      .mockRejectedValueOnce(new Error('Second event failed'));
    await request(app).patch(`/api/v1/legs/${created.body.data.leg.id}`)
      .auth(admin.token, { type: 'bearer' }).send({ status: 'READY', carrierId: roadCarrier }).expect(500);
    expect(await db('shipment_legs').first()).toMatchObject({ status: 'PENDING', carrier_id: null });
    expect(await db('shipment_events')).toHaveLength(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it('serializes shipment completion against adding a pending leg', async () => {
    const created = await create().expect(201);
    await db('shipment_legs').where({ id: created.body.data.leg.id }).update({ status: 'COMPLETED' });
    await db('shipments').where({ id: shipmentId }).update({ status: 'IN_PROGRESS' });
    const [completion, addition] = await Promise.all([
      request(app).patch(`/api/v1/shipments/${shipmentId}`).auth(admin.token, { type: 'bearer' }).send({ status: 'COMPLETED' }),
      create({ sequence: 2 }),
    ]);
    expect([[200, 422], [422, 201]]).toContainEqual([completion.status, addition.status]);
    const parent = await db('shipments').where({ id: shipmentId }).first();
    if (parent.status === 'COMPLETED') {
      expect(await db('shipment_legs').where({ shipment_id: shipmentId }).whereNot('status', 'COMPLETED')).toHaveLength(0);
    }
  });

  describe('route planning', () => {
    it('requires at least one non-cancelled leg', async () => {
      await plan().expect(422);
      const created = await create().expect(201);
      await request(app).post(`/api/v1/legs/${created.body.data.leg.id}/events`)
        .auth(admin.token, { type: 'bearer' }).send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'CANCELLED' } })
        .expect(201);
      await plan().expect(422);
      expect((await db('shipments').where({ id: shipmentId }).first()).status).toBe('DRAFT');
      expect(await db('shipment_events').where({ event_type: 'SHIPMENT_STATUS_CHANGED' })).toHaveLength(0);
    });

    it('allows an incomplete draft to be repaired before planning', async () => {
      const created = await create({ originLocationId: midpoint }).expect(201);
      await plan().expect(422);
      await request(app).patch(`/api/v1/legs/${created.body.data.leg.id}`)
        .auth(admin.token, { type: 'bearer' }).send({ originLocationId: origin }).expect(200);
      await plan().expect(200);
    });

    it('checks the final destination and connections in numeric sequence order', async () => {
      await create({ sequence: 10, destinationLocationId: midpoint }).expect(201);
      await plan().expect(422);
      const last = await create({ sequence: 20 }).expect(201);
      await plan().expect(422); // A -> M, A -> B is disconnected.
      await request(app).patch(`/api/v1/legs/${last.body.data.leg.id}`)
        .auth(admin.token, { type: 'bearer' }).send({ originLocationId: midpoint }).expect(200);
      await plan().expect(200); // Sequence gaps are allowed.
    });

    it('excludes cancelled legs from route connectivity', async () => {
      await create().expect(201);
      const cancelled = await create({ sequence: 2, originLocationId: midpoint, destinationLocationId: origin }).expect(201);
      await request(app).post(`/api/v1/legs/${cancelled.body.data.leg.id}/events`)
        .auth(admin.token, { type: 'bearer' }).send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'CANCELLED' } })
        .expect(201);
      await plan().expect(200);
    });

    it('checks adjacent planned times using UTC instants and accepts equal boundaries', async () => {
      await create({ destinationLocationId: midpoint, plannedDepartureAt: '2026-12-01T08:00:00Z',
        plannedArrivalAt: '2026-12-01T12:00:00Z' }).expect(201);
      const last = await create({ sequence: 2, originLocationId: midpoint,
        plannedDepartureAt: '2026-12-01T13:00:00+02:00', plannedArrivalAt: '2026-12-01T16:00:00Z' }).expect(201);
      await plan().expect(422);
      await request(app).patch(`/api/v1/legs/${last.body.data.leg.id}`)
        .auth(admin.token, { type: 'bearer' }).send({ plannedDepartureAt: '2026-12-01T14:00:00+02:00' }).expect(200);
      await plan().expect(200);
    });

    it('preserves a planned route across leg edits, cancellation commands and insertion', async () => {
      const first = await create({ destinationLocationId: midpoint, plannedArrivalAt: '2026-12-01T12:00:00Z' }).expect(201);
      const last = await create({ sequence: 3, originLocationId: midpoint }).expect(201);
      await plan().expect(200); // Unknown planned dates remain allowed.
      const url = `/api/v1/legs/${last.body.data.leg.id}`;
      for (const body of [{ originLocationId: origin },
        { plannedDepartureAt: '2026-12-01T11:00:00Z' }]) {
        await request(app).patch(url).auth(admin.token, { type: 'bearer' }).send(body).expect(422);
      }
      await request(app).patch(`/api/v1/legs/${first.body.data.leg.id}`)
        .auth(admin.token, { type: 'bearer' }).send({ sequence: 4 }).expect(422);
      await request(app).post(`${url}/events`).auth(admin.token, { type: 'bearer' })
        .send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'CANCELLED' } }).expect(422);
      await create({ sequence: 4 }).expect(422);
      expect(await db('shipment_legs')).toHaveLength(2);
      expect(await db('shipment_events')).toHaveLength(3);
      expect(await db('shipment_legs').where({ id: last.body.data.leg.id }).first())
        .toMatchObject({ status: 'PENDING', origin_location_id: midpoint, planned_departure_at: null });
      await create({ sequence: 2, originLocationId: midpoint, destinationLocationId: midpoint }).expect(201);
    });

    it.each(['PLANNED', 'IN_PROGRESS', 'COMPLETED'])('preserves route endpoints when editing a %s shipment', async (status) => {
      const created = await create().expect(201);
      if (status === 'COMPLETED') await db('shipment_legs').where({ id: created.body.data.leg.id }).update({ status: 'COMPLETED' });
      await db('shipments').where({ id: shipmentId }).update({ status });
      for (const body of [{ originLocationId: midpoint }, { destinationLocationId: midpoint }]) {
        await request(app).patch(`/api/v1/shipments/${shipmentId}`)
          .auth(admin.token, { type: 'bearer' }).send(body).expect(422);
      }
      await request(app).patch(`/api/v1/shipments/${shipmentId}`)
        .auth(admin.token, { type: 'bearer' }).send({ description: 'Metadata correction' }).expect(200);
      expect(await db('shipments').where({ id: shipmentId }).first())
        .toMatchObject({ origin_location_id: origin, destination_location_id: destination });
    });

    it('serializes planning against a draft route edit', async () => {
      const created = await create().expect(201);
      const [planning, edit] = await Promise.all([
        plan(), request(app).patch(`/api/v1/legs/${created.body.data.leg.id}`)
          .auth(admin.token, { type: 'bearer' }).send({ destinationLocationId: midpoint }),
      ]);
      expect([[200, 422], [422, 200]]).toContainEqual([planning.status, edit.status]);
      const parent = await db('shipments').where({ id: shipmentId }).first();
      const leg = await db('shipment_legs').where({ id: created.body.data.leg.id }).first();
      if (parent.status === 'PLANNED') expect(leg.destination_location_id).toBe(destination);
      else {
        expect(parent.status).toBe('DRAFT');
        expect(leg.destination_location_id).toBe(midpoint);
      }
    });

    it('serializes individually valid insertions that would conflict when combined', async () => {
      await create({ sequence: 1, destinationLocationId: midpoint,
        plannedDepartureAt: '2026-12-01T08:00:00Z', plannedArrivalAt: '2026-12-01T09:00:00Z' }).expect(201);
      await create({ sequence: 30, originLocationId: midpoint,
        plannedDepartureAt: '2026-12-01T18:00:00Z', plannedArrivalAt: '2026-12-01T20:00:00Z' }).expect(201);
      await plan().expect(200);
      const results = await Promise.all([
        create({ sequence: 10, originLocationId: midpoint, destinationLocationId: midpoint,
          plannedDepartureAt: '2026-12-01T12:00:00Z', plannedArrivalAt: '2026-12-01T13:00:00Z' }),
        create({ sequence: 20, originLocationId: midpoint, destinationLocationId: midpoint,
          plannedDepartureAt: '2026-12-01T10:00:00Z', plannedArrivalAt: '2026-12-01T11:00:00Z' }),
      ]);
      expect(results.map((response) => response.status).sort()).toEqual([201, 422]);
      expect(await db('shipment_legs')).toHaveLength(3);
      expect(await db('shipment_events')).toHaveLength(4);
    });
  });

  it('reads shipment history with pagination and event or leg filters', async () => {
    const first = await create().expect(201);
    const second = await create({ sequence: 2 }).expect(201);
    const historyPath = `/api/v1/shipments/${shipmentId}/events`;
    const history = await request(app).get(`${historyPath}?pageSize=1&page=1`)
      .auth(customer.token, { type: 'bearer' }).expect(200);
    expect(history.body.data.pagination).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
    const event = history.body.data.events[0];
    expect(event).toMatchObject({ shipmentId, eventType: 'LEG_CREATED', createdBy: admin.id, metadata: {} });
    expect(new Date(event.createdAt).toISOString()).toBe(event.createdAt);
    const filtered = await request(app).get(`${historyPath}?eventType=LEG_CREATED&shipmentLegId=${second.body.data.leg.id}`)
      .auth(dispatcher.token, { type: 'bearer' }).expect(200);
    expect(filtered.body.data.events.map((row: { shipmentLegId: string }) => row.shipmentLegId))
      .toEqual([second.body.data.leg.id]);
    expect(filtered.body.data.pagination.total).toBe(1);
    const empty = await request(app).get(`${historyPath}?eventType=SHIPMENT_CREATED`)
      .auth(admin.token, { type: 'bearer' }).expect(200);
    expect(empty.body.data.events).toEqual([]);
    expect(first.body.data.leg.id).not.toBe(second.body.data.leg.id);
    await request(app).get(historyPath).expect(401);
    await request(app).get(historyPath).auth(otherAdmin.token, { type: 'bearer' }).expect(404);
    await request(app).get(`/api/v1/shipments/${randomUUID()}/events`)
      .auth(admin.token, { type: 'bearer' }).expect(404);
  });

  it.each(['page=0', 'pageSize=101', 'eventType=FAKE', 'shipmentLegId=bad', 'organizationId=ignored'])
  ('validates history filters (%s)', async (query) => {
    await request(app).get(`/api/v1/shipments/${shipmentId}/events?${query}`)
      .auth(admin.token, { type: 'bearer' }).expect(400);
  });

  it('accepts an owned road carrier, a shared air carrier and offset dates', async () => {
    const first = await create({ carrierId: roadCarrier, plannedDepartureAt: '2026-12-01T10:00:00+02:00',
      plannedArrivalAt: '2026-12-01T12:30:00Z' }).expect(201);
    expect(first.body.data.leg).toMatchObject({ carrierId: roadCarrier,
      plannedDepartureAt: '2026-12-01T08:00:00.000Z', plannedArrivalAt: '2026-12-01T12:30:00.000Z' });
    await create({ sequence: 2, transportMode: 'AIR', carrierId: airCarrier }, dispatcher).expect(201);
  });

  it('rejects transport mismatch without writing a leg or event', async () => {
    const response = await create({ carrierId: airCarrier }).expect(422);
    expect(response.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(await db('shipment_legs')).toHaveLength(0);
    expect(await db('shipment_events')).toHaveLength(0);
  });

  it('requires authentication and forbids customer mutations', async () => {
    await request(app).get(path()).expect(401);
    await request(app).post(path()).send({}).expect(401);
    await create({}, customer).expect(403);
    expect(await db('shipment_legs')).toHaveLength(0);
  });

  it('hides foreign and missing parent shipments for both endpoints', async () => {
    for (const id of [foreignShipmentId, randomUUID()]) {
      await create({}, admin, id).expect(404);
      await request(app).get(path(id)).auth(admin.token, { type: 'bearer' }).expect(404);
    }
    const empty = await request(app).get(path()).auth(customer.token, { type: 'bearer' }).expect(200);
    expect(empty.body.data).toEqual({ legs: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } });
  });

  it('does not accept foreign locations or carriers, even for administrators', async () => {
    for (const id of [foreignLocation, randomUUID()]) {
      await create({ originLocationId: id }).expect(404);
      await create({ destinationLocationId: id }).expect(404);
    }
    for (const id of [foreignCarrier, randomUUID()]) await create({ carrierId: id }).expect(404);
    expect(await db('shipment_legs')).toHaveLength(0);
  });

  it('isolates each parent and permits the same sequence in another shipment', async () => {
    const own = await create().expect(201);
    await create().expect(409);
    await create({ destinationLocationId: foreignLocation, carrierId: foreignCarrier }, otherAdmin, foreignShipmentId).expect(201);
    for (const user of [admin, dispatcher, customer]) {
      const response = await request(app).get(path()).auth(user.token, { type: 'bearer' }).expect(200);
      expect(response.body.data.legs.map((leg: { id: string }) => leg.id)).toEqual([own.body.data.leg.id]);
      expect(response.body.data.pagination.total).toBe(1);
    }
    await request(app).get(path()).auth(otherAdmin.token, { type: 'bearer' }).expect(404);
  });

  it.each([
    { sequence: 0 }, { sequence: -1 }, { sequence: 1.5 }, { sequence: '1' }, { sequence: 2147483648 },
    { transportMode: 'SEA' }, { originLocationId: 'bad' }, { destinationLocationId: null }, { carrierId: 'bad' },
    { plannedDepartureAt: '2026-12-01' }, { plannedArrivalAt: '2026-02-30T10:00:00Z' },
    { plannedDepartureAt: '2026-12-01T10:00:00' },
    { plannedDepartureAt: '2026-12-01T10:00:00Z', plannedArrivalAt: '2026-12-01T11:00:00+02:00' },
    { shipmentId: randomUUID() }, { status: 'COMPLETED' }, { actualArrivalAt: '2026-12-01T12:00:00Z' },
    { organizationId: randomUUID() },
  ])('rejects invalid or server-owned fields (%j)', async (input) => {
    await create(input).expect(400);
    expect(await db('shipment_legs')).toHaveLength(0);
  });

  it('accepts unknown, partial and equal planned times', async () => {
    await create({ carrierId: null, plannedDepartureAt: null, plannedArrivalAt: null }).expect(201);
    await create({ sequence: 2, plannedArrivalAt: '2026-12-01T10:00:00Z' }).expect(201);
    await create({ sequence: 3, plannedDepartureAt: '2026-12-01T10:00:00Z',
      plannedArrivalAt: '2026-12-01T10:00:00Z' }).expect(201);
  });

  it('lists by numeric sequence with pagination and filters', async () => {
    await create({ sequence: 10 }).expect(201);
    await create({ sequence: 2, transportMode: 'AIR', carrierId: airCarrier }).expect(201);
    await create({ sequence: 1 }).expect(201);
    for (const [page, sequences] of [[1, [1, 2]], [2, [10]], [3, []]] as const) {
      const response = await request(app).get(`${path()}?pageSize=2&page=${page}`)
        .auth(customer.token, { type: 'bearer' }).expect(200);
      expect(response.body.data.legs.map((leg: { sequence: number }) => leg.sequence)).toEqual(sequences);
      expect(response.body.data.pagination).toEqual({ page, pageSize: 2, total: 3, totalPages: 2 });
    }
    const filtered = await request(app).get(`${path()}?status=PENDING&transportMode=AIR`)
      .auth(customer.token, { type: 'bearer' }).expect(200);
    expect(filtered.body.data.legs).toHaveLength(1);
    expect(filtered.body.data.legs[0].sequence).toBe(2);
    expect(filtered.body.data.pagination.total).toBe(1);
    const empty = await request(app).get(`${path()}?status=COMPLETED`)
      .auth(customer.token, { type: 'bearer' }).expect(200);
    expect(empty.body.data.pagination.total).toBe(0);
  });

  it.each(['page=0', 'page=1.5', 'page=1000001', 'pageSize=0', 'pageSize=101',
    'page=1&page=2', 'status=BAD', 'transportMode=SEA', 'organizationId=ignored'])('validates filters (%s)', async (query) => {
    await request(app).get(`${path()}?${query}`).auth(admin.token, { type: 'bearer' }).expect(400);
  });

  it('validates parent UUIDs', async () => {
    await create({}, admin, 'bad').expect(400);
    await request(app).get(path('bad')).auth(admin.token, { type: 'bearer' }).expect(400);
  });

  it('rolls back when recording the event fails', async () => {
    vi.spyOn(repository, 'recordLegCreated').mockRejectedValueOnce(new Error('Simulated event failure'));
    await create().expect(500);
    expect(await db('shipment_legs')).toHaveLength(0);
    expect(await db('shipment_events')).toHaveLength(0);
    expect(publish).not.toHaveBeenCalled();
  });

  it('publishes committed leg changes and emits status notifications only for actual transitions', async () => {
    const committed: Promise<unknown>[] = [];
    publish.mockImplementation((update) => {
      if ('legId' in update) committed.push(db('shipment_legs').where({ id: update.legId }).first());
    });
    const created = await create().expect(201);
    const legId = created.body.data.leg.id;
    const scope = { organizationId: admin.organizationId, shipmentId, legId };
    expect(publish).toHaveBeenCalledExactlyOnceWith({ event: 'leg:updated', ...scope });
    for (const row of await Promise.all(committed)) expect(row).toBeDefined();
    publish.mockClear();
    await request(app).patch(`/api/v1/legs/${legId}`).auth(admin.token, { type: 'bearer' })
      .send({ status: 'READY' }).expect(200);
    expect(publish.mock.calls.map(([update]) => update.event)).toEqual(['leg:updated', 'leg:status_changed']);
    publish.mockClear();
    await request(app).patch(`/api/v1/legs/${legId}`).auth(admin.token, { type: 'bearer' })
      .send({ status: 'READY' }).expect(200);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ event: 'leg:updated', ...scope });
    publish.mockClear();
    await plan().expect(200);
    expect(publish.mock.calls.map(([update]) => update.event)).toEqual(['shipment:updated', 'shipment:status_changed']);
    publish.mockClear();
    await plan().expect(200);
    expect(publish).toHaveBeenCalledExactlyOnceWith({ event: 'shipment:updated', organizationId: admin.organizationId, shipmentId });
    publish.mockClear();
    await request(app).post(`/api/v1/legs/${legId}/events`).auth(admin.token, { type: 'bearer' })
      .send({ eventType: 'LEG_STATUS_CHANGED', metadata: { status: 'IN_PROGRESS' } }).expect(201);
    expect(publish.mock.calls.map(([update]) => update.event)).toEqual(['leg:updated', 'leg:status_changed']);
  });

  it('handles concurrent duplicate sequence numbers atomically', async () => {
    const results = await Promise.all([create(), create()]);
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await db('shipment_legs')).toHaveLength(1);
    expect(await db('shipment_events')).toHaveLength(1);
  });
});
