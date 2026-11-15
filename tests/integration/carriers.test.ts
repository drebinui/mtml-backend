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
import * as tokens from '../../src/database/migrations/20261114000009_create_refresh_tokens';
import { AuthService } from '../../src/modules/auth/auth.service';
import { CarriersService } from '../../src/modules/carriers/carriers.service';
import { captureLogs } from '../helpers/log-capture';
import { ReferenceCache } from '../../src/cache/reference-cache';
import { MemoryReferenceStore } from '../helpers/reference-store';
import * as repository from '../../src/modules/carriers/carriers.repository';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';

describe.skipIf(!databaseUrl)('carriers API with PostgreSQL', () => {
  let db: Knex;
  let app: ReturnType<typeof createApp>;
  let ownerId: string, otherId: string;
  let admin: string, dispatcher: string, customer: string, otherAdmin: string;
  let sharedId: string, ownId: string, foreignId: string;
  const schema = `carriers_test_${randomUUID().replaceAll('-', '')}`;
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
    return request(app).post('/api/v1/carriers').auth(token, { type: 'bearer' })
      .send({ name: 'Road carrier', transportMode: 'ROAD', ...overrides });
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
      for (const migration of [organizations, users, carriers, tokens]) await migration.up(trx);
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
    }, { carriers: new CarriersService(db, cache) });
  });

  beforeEach(async () => {
    store.entries.clear();
    await db('carriers').delete();
    const rows = await db('carriers').insert([
      { organization_id: null, name: 'Shared carrier', transport_mode: 'ROAD' },
      { organization_id: ownerId, name: 'Own carrier', transport_mode: 'ROAD' },
      { organization_id: otherId, name: 'Foreign airline', transport_mode: 'AIR' },
    ]).returning('id');
    [sharedId, ownId, foreignId] = rows.map((row) => row.id);
  });
  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it.each(['ROAD', 'AIR'])('creates an owned %s carrier with trimmed name', async (transportMode) => {
    const response = await create({ name: ' Carrier ', transportMode }).expect(201)
      .expect('Cache-Control', 'no-store');
    const carrier = response.body.data.carrier;
    expect(carrier).toMatchObject({ name: 'Carrier', organizationId: ownerId, transportMode });
    expect(new Date(carrier.createdAt).toISOString()).toBe(carrier.createdAt);
    expect((await db('carriers').where({ id: carrier.id }).first()).organization_id).toBe(ownerId);
  });

  it('allows dispatchers to create, forbids customers and requires authentication', async () => {
    await create({}, dispatcher).expect(201);
    await create({}, customer).expect(403);
    await request(app).get('/api/v1/carriers').expect(401);
    await request(app).post('/api/v1/carriers').send({}).expect(401);
    expect(await db('carriers')).toHaveLength(4);
  });

  it('lists only shared and own carriers for all roles, including administrators', async () => {
    for (const token of [admin, dispatcher, customer, otherAdmin]) {
      const response = await request(app).get('/api/v1/carriers').auth(token, { type: 'bearer' }).expect(200);
      const ids = response.body.data.carriers.map((carrier: { id: string }) => carrier.id).sort();
      expect(ids).toEqual([sharedId, token === otherAdmin ? foreignId : ownId].sort());
      expect(response.body.data.pagination).toEqual({ page: 1, pageSize: 20, total: 2, totalPages: 1 });
    }
  });

  it('filters both shared and owned carriers without exposing foreign data or counts', async () => {
    const empty = await request(app).get('/api/v1/carriers?transportMode=AIR')
      .auth(admin, { type: 'bearer' }).expect(200);
    expect(empty.body.data).toEqual({ carriers: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } });
    await create({ transportMode: 'AIR' }).expect(201);
    const road = await request(app).get('/api/v1/carriers?transportMode=ROAD')
      .auth(admin, { type: 'bearer' }).expect(200);
    expect(road.body.data.carriers.map((carrier: { id: string }) => carrier.id).sort()).toEqual([sharedId, ownId].sort());
    expect(road.body.data.pagination.total).toBe(2);
  });

  it('allows duplicate names', async () => {
    await create().expect(201);
    await create().expect(201);
    expect(await db('carriers').where({ organization_id: ownerId, name: 'Road carrier' })).toHaveLength(2);
  });

  it('caches pages and totals per tenant and filter and refreshes them after creation', async () => {
    const list = vi.spyOn(repository, 'listCarriers');
    const get = (query = '', token = customer) => request(app).get(`/api/v1/carriers${query}`)
      .auth(token, { type: 'bearer' }).expect(200).expect('Cache-Control', 'no-store');
    const first = await get();
    expect((await get()).body).toEqual(first.body);
    await get('', otherAdmin);
    await get('?transportMode=ROAD');
    await get('?pageSize=1&page=2');
    expect(list).toHaveBeenCalledTimes(4);
    await create().expect(201);
    expect((await get()).body.data.pagination.total).toBe(3);
    expect((await get('?transportMode=ROAD')).body.data.pagination.total).toBe(3);
    await get('', otherAdmin);
    expect(list).toHaveBeenCalledTimes(6);
  });

  it('keeps cached lists after rejected or failed creation and still authenticates cache hits', async () => {
    const list = vi.spyOn(repository, 'listCarriers');
    const get = () => request(app).get('/api/v1/carriers').auth(customer, { type: 'bearer' });
    await get().expect(200);
    await create({}, customer).expect(403);
    vi.spyOn(repository, 'insertCarrier').mockRejectedValueOnce(new Error('Simulated database failure'));
    await create().expect(500);
    await get().expect(200);
    expect(list).toHaveBeenCalledTimes(1);
    const claims = jwt.decode(customer) as jwt.JwtPayload;
    await db('refresh_tokens').where({ user_id: claims.sub }).update({ revoked_at: new Date() });
    try { await get().expect(401); }
    finally { await db('refresh_tokens').where({ user_id: claims.sub }).update({ revoked_at: null }); }
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('rejects a cached response containing another organization\'s carriers', async () => {
    const get = () => request(app).get('/api/v1/carriers').auth(customer, { type: 'bearer' }).expect(200);
    await get();
    const cached = [...store.entries.values()].find((entry) => entry.value.startsWith('{'))!;
    const value = JSON.parse(cached.value);
    value.carriers[0].organizationId = otherId;
    value.carriers[0].name = 'Foreign secret';
    cached.value = JSON.stringify(value);
    const response = await get();
    expect(JSON.stringify(response.body)).not.toContain('Foreign secret');
    expect(response.body.data.carriers.map((carrier: { id: string }) => carrier.id).sort()).toEqual([sharedId, ownId].sort());
  });

  it.each([{ name: '' }, { name: '   ' }, { name: 'x'.repeat(256) }, { transportMode: 'SEA' },
    { transportMode: 'road' }, { transportMode: null }, { organizationId: null },
    { organizationId: randomUUID() }, { id: randomUUID() },
  ])('rejects invalid or client-controlled fields (%j)', async (input) => {
    await create(input).expect(400);
    expect(await db('carriers')).toHaveLength(3);
  });

  it('returns stable pages and an empty out-of-range page', async () => {
    await db('carriers').update({ created_at: new Date('2026-01-01T00:00:00Z') });
    const ids: string[] = [];
    for (const page of [1, 2]) {
      const response = await request(app).get(`/api/v1/carriers?pageSize=1&page=${page}`)
        .auth(customer, { type: 'bearer' }).expect(200);
      ids.push(response.body.data.carriers[0].id);
      expect(response.body.data.pagination).toEqual({ page, pageSize: 1, total: 2, totalPages: 2 });
    }
    expect(ids).toEqual([sharedId, ownId].sort().reverse());
    const empty = await request(app).get('/api/v1/carriers?pageSize=1&page=3')
      .auth(admin, { type: 'bearer' }).expect(200);
    expect(empty.body.data.carriers).toEqual([]);
    expect(empty.body.data.pagination.total).toBe(2);
  });

  it.each(['page=0', 'page=-1', 'page=1.5', 'page=1000001', 'pageSize=0', 'pageSize=101',
    'page=1&page=2', 'transportMode=SEA', 'organizationId=ignored'])('validates filters (%s)', async (query) => {
    await request(app).get(`/api/v1/carriers?${query}`).auth(admin, { type: 'bearer' }).expect(400);
  });
});
