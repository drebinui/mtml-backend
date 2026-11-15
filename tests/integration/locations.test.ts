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
import * as locations from '../../src/database/migrations/20261114000003_create_locations';
import * as tokens from '../../src/database/migrations/20261114000009_create_refresh_tokens';
import { AuthService } from '../../src/modules/auth/auth.service';
import { LocationsService } from '../../src/modules/locations/locations.service';
import { captureLogs } from '../helpers/log-capture';
import { ReferenceCache } from '../../src/cache/reference-cache';
import { MemoryReferenceStore } from '../helpers/reference-store';
import * as repository from '../../src/modules/locations/locations.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
const valid = { name: 'Warehouse', type: 'WAREHOUSE', countryCode: 'MD', latitude: 47, longitude: 29 };

describe.skipIf(!databaseUrl)('locations API with PostgreSQL', () => {
  let db: Knex;
  let app: ReturnType<typeof createApp>;
  let ownerId: string, otherId: string;
  let admin: string, dispatcher: string, customer: string, otherAdmin: string;
  let sharedId: string, ownId: string, foreignId: string;
  const schema = `locations_test_${randomUUID().replaceAll('-', '')}`;
  const store = new MemoryReferenceStore();
  const cache = new ReferenceCache(store, { namespace: schema, ttlSeconds: 300, timeoutMs: 200 }, captureLogs().logger);

  async function actor(organizationId: string, role: 'admin' | 'dispatcher' | 'customer') {
    const [user] = await db('users').insert({
      organization_id: organizationId, email: `${randomUUID()}@example.com`, password_hash: 'test-only-hash',
      first_name: 'Test', last_name: 'User', role,
    }).returning('id');
    const familyId = randomUUID();
    await db('refresh_tokens').insert({
      user_id: user.id, family_id: familyId, token_hash: randomBytes(32).toString('hex'),
      expires_at: new Date(Date.now() + 3_600_000),
    });
    return jwt.sign({ sub: user.id, organizationId, role, sid: familyId, token_use: 'access', jti: randomUUID() },
      secret, { algorithm: 'HS256', issuer: 'mtms', audience: 'mtms-api', expiresIn: 900 });
  }

  function create(overrides: Record<string, unknown> = {}, token = admin) {
    return request(app).post('/api/v1/locations').auth(token, { type: 'bearer' }).send({ ...valid, ...overrides });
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
      for (const migration of [organizations, users, locations, tokens]) await migration.up(trx);
    });
    const owners = await db('organizations').insert([{ name: 'Owner A' }, { name: 'Owner B' }]).returning('id');
    ownerId = owners[0].id;
    otherId = owners[1].id;
    admin = await actor(ownerId, 'admin');
    dispatcher = await actor(ownerId, 'dispatcher');
    customer = await actor(ownerId, 'customer');
    otherAdmin = await actor(otherId, 'admin');
    app = createApp(captureLogs().logger, async () => true, {
      service: new AuthService(db, secret), secureCookie: false,
    }, { locations: new LocationsService(db, cache) });
  });

  beforeEach(async () => {
    store.entries.clear();
    await db('locations').delete();
    const points = await db('locations').insert([
      { organization_id: null, name: 'Shared city', type: 'CITY', country_code: 'MD', city: 'Chisinau' },
      { organization_id: ownerId, name: 'Own warehouse', type: 'WAREHOUSE', country_code: 'MD', city: 'Chisinau' },
      { organization_id: otherId, name: 'Foreign airport', type: 'AIRPORT', country_code: 'DE', city: 'Frankfurt', iata_code: 'FRA' },
    ].map((point) => ({ ...point, latitude: 47, longitude: 29 }))).returning('id');
    [sharedId, ownId, foreignId] = points.map((point) => point.id);
  });
  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it('creates a normalized point owned by the authenticated organization', async () => {
    const response = await create({ name: ' Airport ', type: 'AIRPORT', countryCode: ' md ',
      city: ' Chisinau ', iataCode: ' rmo ' }).expect(201).expect('Cache-Control', 'no-store');
    const point = response.body.data.location;
    expect(point).toMatchObject({ organizationId: ownerId, name: 'Airport', type: 'AIRPORT',
      countryCode: 'MD', city: 'Chisinau', latitude: 47, longitude: 29, iataCode: 'RMO' });
    expect(new Date(point.createdAt).toISOString()).toBe(point.createdAt);
    expect((await db('locations').where({ id: point.id }).first()).organization_id).toBe(ownerId);
  });

  it('allows dispatchers and forbids customers from creating points', async () => {
    const response = await create({}, dispatcher).expect(201);
    expect(response.body.data.location).toMatchObject({ organizationId: ownerId, city: null, iataCode: null });
    await create({}, customer).expect(403);
    expect(await db('locations')).toHaveLength(4);
  });

  it('requires authentication', async () => {
    await request(app).get('/api/v1/locations').expect(401);
    await request(app).post('/api/v1/locations').send(valid).expect(401);
  });

  it('caches normalized filters and pagination and invalidates only the creating organization', async () => {
    const list = vi.spyOn(repository, 'listLocations');
    const get = (query = '', token = customer) => request(app).get(`/api/v1/locations${query}`)
      .auth(token, { type: 'bearer' }).expect(200).expect('Cache-Control', 'no-store');
    const first = await get('?countryCode=md&type=WAREHOUSE');
    expect((await get('?type=WAREHOUSE&countryCode=MD')).body).toEqual(first.body);
    await get();
    await get('?pageSize=1&page=2');
    await get('', otherAdmin);
    expect(list).toHaveBeenCalledTimes(4);
    await create().expect(201);
    expect((await get()).body.data.pagination.total).toBe(3);
    expect((await get('?countryCode=MD&type=WAREHOUSE')).body.data.pagination.total).toBe(2);
    await get('', otherAdmin);
    expect(list).toHaveBeenCalledTimes(6);
  });

  it('does not invalidate a valid cached list when creation violates a database constraint', async () => {
    await create({ type: 'AIRPORT', iataCode: 'RMO' }).expect(201);
    const list = vi.spyOn(repository, 'listLocations');
    const get = () => request(app).get('/api/v1/locations').auth(customer, { type: 'bearer' }).expect(200);
    const first = await get();
    await create({ type: 'AIRPORT', iataCode: 'RMO' }).expect(409);
    expect((await get()).body).toEqual(first.body);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('recovers from cached foreign locations without disclosing their data', async () => {
    const get = () => request(app).get('/api/v1/locations').auth(customer, { type: 'bearer' }).expect(200);
    await get();
    const cached = [...store.entries.values()].find((entry) => entry.value.startsWith('{'))!;
    const value = JSON.parse(cached.value);
    value.locations[0].organizationId = otherId;
    value.locations[0].name = 'Foreign secret';
    cached.value = JSON.stringify(value);
    const response = await get();
    expect(JSON.stringify(response.body)).not.toContain('Foreign secret');
    expect(response.body.data.locations.map((point: { id: string }) => point.id).sort()).toEqual([sharedId, ownId].sort());
  });

  it('lists only shared and own points for every role, including administrators', async () => {
    for (const token of [admin, dispatcher, customer, otherAdmin]) {
      const response = await request(app).get('/api/v1/locations').auth(token, { type: 'bearer' }).expect(200);
      const ids = response.body.data.locations.map((point: { id: string }) => point.id).sort();
      expect(ids).toEqual([sharedId, token === otherAdmin ? foreignId : ownId].sort());
      expect(response.body.data.pagination).toEqual({ page: 1, pageSize: 20, total: 2, totalPages: 1 });
    }
  });

  it('combines filters without leaking foreign points', async () => {
    const empty = await request(app).get('/api/v1/locations?type=AIRPORT&countryCode=de&city=frankfurt&iataCode=fra')
      .auth(admin, { type: 'bearer' }).expect(200);
    expect(empty.body.data.locations).toEqual([]);
    const created = await create({ type: 'AIRPORT', countryCode: 'DE', city: 'Frankfurt', iataCode: 'FRA' }).expect(201);
    const filtered = await request(app).get('/api/v1/locations?type=AIRPORT&countryCode=de&city=frankfurt&iataCode=fra')
      .auth(admin, { type: 'bearer' }).expect(200);
    expect(filtered.body.data.locations.map((point: { id: string }) => point.id))
      .toEqual([created.body.data.location.id]);
    expect(filtered.body.data.pagination.total).toBe(1);
  });

  it('scopes airport IATA uniqueness to ownership and handles concurrent duplicates', async () => {
    await db('locations').insert({ name: 'Shared airport', type: 'AIRPORT', country_code: 'DE',
      iata_code: 'FRA', latitude: 50, longitude: 8 });
    const results = await Promise.all([create({ type: 'AIRPORT', iataCode: 'fra' }),
      create({ type: 'AIRPORT', iataCode: 'FRA' })]);
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    expect(await db('locations').where({ organization_id: ownerId, iata_code: 'FRA' })).toHaveLength(1);
  });

  it.each([
    { name: '' }, { name: 'x'.repeat(256) }, { type: 'PORT' }, { countryCode: 'MDA' },
    { city: ' ' }, { city: 'x'.repeat(101) }, { latitude: 90.1 }, { latitude: -90.1 },
    { longitude: 180.1 }, { longitude: -180.1 }, { latitude: '47' }, { longitude: null },
    { iataCode: 'RMO' }, { type: 'AIRPORT', iataCode: 'RM00' },
    { organizationId: null }, { organizationId: randomUUID() }, { id: randomUUID() },
  ])('rejects invalid or client-controlled fields (%j)', async (input) => {
    await create(input).expect(400);
    expect(await db('locations')).toHaveLength(3);
  });

  it.each([[-90, -180], [90, 180]])('accepts coordinate boundaries %s, %s', async (latitude, longitude) => {
    await create({ latitude, longitude, city: null, iataCode: null }).expect(201);
  });

  it('returns stable pages, filtered totals and empty out-of-range pages', async () => {
    await db('locations').update({ created_at: new Date('2026-01-01T00:00:00Z') });
    const ids: string[] = [];
    for (const page of [1, 2]) {
      const response = await request(app).get(`/api/v1/locations?pageSize=1&page=${page}`)
        .auth(customer, { type: 'bearer' }).expect(200);
      expect(response.body.data.pagination).toEqual({ page, pageSize: 1, total: 2, totalPages: 2 });
      ids.push(response.body.data.locations[0].id);
    }
    expect(ids).toEqual([sharedId, ownId].sort().reverse());
    const empty = await request(app).get('/api/v1/locations?pageSize=1&page=3')
      .auth(admin, { type: 'bearer' }).expect(200);
    expect(empty.body.data.locations).toEqual([]);
    expect(empty.body.data.pagination.total).toBe(2);
  });

  it.each(['page=0', 'page=1.5', 'page=1000001', 'pageSize=101', 'pageSize=0',
    'page=1&page=2', 'countryCode=MDA', 'type=PORT', 'city=', 'iataCode=12A', 'organizationId=ignored'])
  ('validates query parameters (%s)', async (query) => {
    await request(app).get(`/api/v1/locations?${query}`).auth(admin, { type: 'bearer' }).expect(400);
  });
});
