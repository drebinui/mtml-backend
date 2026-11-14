import knex, { type Knex } from 'knex';
import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/app';
import { parseEnv } from '../../src/config/env-schema';
import { createDatabaseConfig } from '../../src/database/config';
import * as organizations from '../../src/database/migrations/20261114000000_create_organizations';
import * as users from '../../src/database/migrations/20261114000001_create_users';
import * as tokens from '../../src/database/migrations/20261114000009_create_refresh_tokens';
import { AuthService } from '../../src/modules/auth/auth.service';
import { BootstrapService } from '../../src/modules/auth/bootstrap.service';
import * as repository from '../../src/modules/auth/auth.repository';
import { captureLogs } from '../helpers/log-capture';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
const password = 'test password with spaces';

describe.skipIf(!databaseUrl)('authentication with PostgreSQL', { timeout: 20000 }, () => {
  let db: Knex;
  const schema = `login_test_${randomUUID().replaceAll('-', '')}`;
  let userId: string;
  let organizationId: string;

  function fixture() {
    const logs = captureLogs();
    const service = new AuthService(db, secret);
    const app = createApp(logs.logger, async () => true, { service, secureCookie: false });
    return { app, service, logs };
  }

  async function session() {
    const result = await new AuthService(db, secret).login('admin@example.com', password);
    return { ...result, cookie: `refresh_token=${result.refreshToken}` };
  }

  beforeEach(async () => { await db('refresh_tokens').delete(); });

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !url.pathname.endsWith('_test') || url.searchParams.has('host') || url.searchParams.has('hostaddr')) {
      throw new Error('Integration tests require a local dedicated database ending in _test.');
    }
    const env = parseEnv({
      NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: databaseUrl!, REDIS_URL: 'redis://localhost:6379',
    });
    db = knex({ ...createDatabaseConfig(env), searchPath: [schema] });
    await db.schema.createSchema(schema);
    await db.transaction(async (trx) => {
      await organizations.up(trx);
      await users.up(trx);
      await tokens.up(trx);
    });
    ({ userId, organizationId } = await new BootstrapService(db).createFirstAdmin({
      organizationName: 'Login test', email: 'admin@example.com',
      firstName: 'Test', lastName: 'Admin', password,
    }));
    await db('users').where({ id: userId }).update({ email: 'Admin@Example.COM' });
  }, 30000);

  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it('authenticates the bootstrapped user and persists only the refresh hash', async () => {
    const app = createApp(captureLogs().logger, async () => true, {
      service: new AuthService(db, secret), secureCookie: false,
    });
    const response = await request(app).post('/api/v1/auth/login')
      .send({ email: ' ADMIN@example.com ', password }).expect(200);
    expect(response.body.data.user).toMatchObject({ id: userId, organizationId, role: 'admin' });
    const refreshToken = response.headers['set-cookie']![0]!.split(';')[0]!.split('=')[1]!;
    const stored = await db('refresh_tokens').where({ user_id: userId }).first();
    const claims = jwt.verify(response.body.data.accessToken, secret) as jwt.JwtPayload;
    expect(stored).toMatchObject({
      user_id: userId, family_id: claims.sid, revoked_at: null,
      token_hash: createHash('sha256').update(refreshToken).digest('hex'),
    });
    expect(stored.expires_at.getTime() - stored.created_at.getTime())
      .toBeGreaterThan(604_790_000);
    expect(JSON.stringify(stored)).not.toContain(refreshToken);
    for (const credentials of [
      { email: 'admin@example.com', password: 'wrong' },
      { email: 'missing@example.com', password },
    ]) {
      await request(app).post('/api/v1/auth/login').send(credentials).expect(401);
    }
    expect(await db('refresh_tokens')).toHaveLength(1);
  });

  it('completes login -> me -> refresh -> me -> logout -> me (401)', async () => {
    const { app, logs } = fixture();
    const browser = request.agent(app);

    const login = await browser.post('/api/v1/auth/login')
      .send({ email: 'admin@example.com', password }).expect(200);
    const firstToken = login.body.data.accessToken;
    const firstMe = await browser.get('/api/v1/users/me')
      .auth(firstToken, { type: 'bearer' }).expect(200);
    expect(firstMe.body.data.user).toMatchObject({ id: userId, organizationId, role: 'admin' });

    // The agent stores and replaces cookies, as a browser would.
    const refresh = await browser.post('/api/v1/auth/refresh').send({}).expect(200);
    const newToken = refresh.body.data.accessToken;
    expect(newToken).not.toBe(firstToken);
    const refreshedMe = await browser.get('/api/v1/users/me')
      .auth(newToken, { type: 'bearer' }).expect(200);
    expect(refreshedMe.body).toEqual(firstMe.body);

    await browser.post('/api/v1/auth/logout').send({}).expect(204);
    for (const token of [firstToken, newToken]) {
      await browser.get('/api/v1/users/me').auth(token, { type: 'bearer' }).expect(401);
      expect(logs.output()).not.toContain(token);
    }
    await browser.post('/api/v1/auth/refresh').send({}).expect(401);
    expect(await db('refresh_tokens').whereNull('revoked_at')).toHaveLength(0);
    expect(logs.output()).not.toContain(password);
  });

  it('rotates tokens atomically and returns the current user through Bearer authentication', async () => {
    const f = fixture();
    const initial = await session();
    const response = await request(f.app).post('/api/v1/auth/refresh')
      .set('Cookie', initial.cookie).send({}).expect(200).expect('Cache-Control', 'no-store');
    const cookie = response.headers['set-cookie']![0]!.split(';')[0]!;
    expect(cookie).not.toBe(initial.cookie);
    const old = await db('refresh_tokens').where({ token_hash: createHash('sha256')
      .update(initial.refreshToken).digest('hex') }).first();
    expect(old.revoked_at).toBeInstanceOf(Date);
    const rows = await db('refresh_tokens').where({ family_id: old.family_id });
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.revoked_at === null)).toHaveLength(1);
    const me = await request(f.app).get('/api/v1/users/me')
      .auth(response.body.data.accessToken, { type: 'bearer' }).expect(200);
    expect(me.body).toEqual({ data: { user: response.body.data.user } });
    expect(me.text).not.toContain('password');
    await request(f.app).post('/api/v1/auth/refresh').set('Cookie', cookie).send({}).expect(200);
    for (const token of [initial.refreshToken, response.body.data.accessToken]) {
      expect(f.logs.output()).not.toContain(token);
    }
  });

  it('commits family revocation after reuse and leaves other sessions active', async () => {
    const f = fixture();
    const first = await session();
    const other = await session();
    const rotated = await request(f.app).post('/api/v1/auth/refresh')
      .set('Cookie', first.cookie).send({}).expect(200);
    const replay = await request(f.app).post('/api/v1/auth/refresh')
      .set('Cookie', first.cookie).send({}).expect(401);
    expect(replay.headers['set-cookie']![0]).toContain('Expires=Thu, 01 Jan 1970');
    await request(f.app).get('/api/v1/users/me')
      .auth(rotated.body.data.accessToken, { type: 'bearer' }).expect(401);
    await request(f.app).post('/api/v1/auth/refresh')
      .set('Cookie', rotated.headers['set-cookie']![0]!.split(';')[0]!).send({}).expect(401);
    await request(f.app).get('/api/v1/users/me').auth(other.accessToken, { type: 'bearer' }).expect(200);
    const active = await db('refresh_tokens').whereNull('revoked_at');
    expect(active).toHaveLength(1);
  });

  it('serializes concurrent refresh requests and detects the losing request as reuse', async () => {
    const f = fixture();
    const initial = await session();
    const results = await Promise.all([1, 2].map(() => request(f.app).post('/api/v1/auth/refresh')
      .set('Cookie', initial.cookie).send({})));
    expect(results.map((result) => result.status).sort()).toEqual([200, 401]);
    expect(await db('refresh_tokens').whereNull('revoked_at')).toHaveLength(0);
    expect(await db('refresh_tokens')).toHaveLength(2);
  });

  it('rolls back revocation if inserting the replacement token fails', async () => {
    const f = fixture();
    const initial = await session();
    vi.spyOn(repository, 'saveRefreshToken').mockRejectedValueOnce(new Error('Simulated insert failure'));
    const failed = await request(f.app).post('/api/v1/auth/refresh')
      .set('Cookie', initial.cookie).send({}).expect(500);
    expect(failed.headers['set-cookie']).toBeUndefined();
    expect(await db('refresh_tokens').whereNull('revoked_at')).toHaveLength(1);
    await request(f.app).post('/api/v1/auth/refresh').set('Cookie', initial.cookie).send({}).expect(200);
  });

  it('logs out the session using a rotated cookie and immediately rejects its access tokens', async () => {
    const f = fixture();
    const initial = await session();
    await f.service.refresh(initial.refreshToken);
    const response = await request(f.app).post('/api/v1/auth/logout')
      .set('Cookie', initial.cookie).send({}).expect(204);
    expect(response.headers['set-cookie']![0]).toContain('Expires=Thu, 01 Jan 1970');
    expect(await db('refresh_tokens').whereNull('revoked_at')).toHaveLength(0);
    await request(f.app).get('/api/v1/users/me').auth(initial.accessToken, { type: 'bearer' }).expect(401);
    await request(f.app).post('/api/v1/auth/logout').set('Cookie', initial.cookie).send({}).expect(204);
  });

  it('serializes logout against refresh so no replacement session survives logout', async () => {
    const f = fixture();
    const initial = await session();
    const [refresh, logout] = await Promise.all([
      request(f.app).post('/api/v1/auth/refresh').set('Cookie', initial.cookie).send({}),
      request(f.app).post('/api/v1/auth/logout').set('Cookie', initial.cookie).send({}),
    ]);
    expect([200, 401]).toContain(refresh.status);
    expect(logout.status).toBe(204);
    expect(await db('refresh_tokens').whereNull('revoked_at')).toHaveLength(0);
  });

  it('rejects expired sessions and never revives their tokens', async () => {
    const f = fixture();
    const initial = await session();
    await db('refresh_tokens').update({
      created_at: new Date(Date.now() - 20000), expires_at: new Date(Date.now() - 10000),
    });
    await request(f.app).post('/api/v1/auth/refresh').set('Cookie', initial.cookie).send({}).expect(401);
    await request(f.app).get('/api/v1/users/me').auth(initial.accessToken, { type: 'bearer' }).expect(401);
    expect(await db('refresh_tokens')).toHaveLength(1);
  });

  it('revokes tokens created after the revoking transaction began', async () => {
    const f = fixture();
    const initial = await session();
    await db.transaction(async (earlier) => {
      // CURRENT_TIMESTAMP remains fixed even while this transaction waits for another request.
      await earlier.raw('SELECT pg_sleep(0.01)');
      await f.service.refresh(initial.refreshToken);
      const hash = createHash('sha256').update(initial.refreshToken).digest('hex');
      const token = await repository.lockRefreshToken(earlier, hash);
      await repository.revokeFamily(earlier, token!.family_id);
    });
    expect(await db('refresh_tokens').whereNull('revoked_at')).toHaveLength(0);
  });

  it('uses the current role and rejects mismatched tenant, user and family claims', async () => {
    const f = fixture();
    const initial = await session();
    await db('users').where({ id: userId }).update({ role: 'customer' });
    const me = await request(f.app).get('/api/v1/users/me')
      .auth(initial.accessToken, { type: 'bearer' }).expect(200);
    expect(me.body.data.user.role).toBe('customer');
    // A signed JWT cannot choose a different tenant or another user's session.
    const claims = jwt.decode(initial.accessToken) as jwt.JwtPayload;
    for (const changes of [{ organizationId: randomUUID() }, { sub: randomUUID() }, { sid: randomUUID() }]) {
      const token = jwt.sign({ ...claims, ...changes }, secret, { algorithm: 'HS256' });
      await request(f.app).get('/api/v1/users/me').auth(token, { type: 'bearer' }).expect(401);
    }
    await db('users').where({ id: userId }).update({ role: 'admin' });
  });

  it('rejects deleted users and their refresh tokens', async () => {
    const f = fixture();
    const initial = await session();
    const user = await db('users').where({ id: userId }).first();
    await db('users').where({ id: userId }).delete();
    await request(f.app).get('/api/v1/users/me').auth(initial.accessToken, { type: 'bearer' }).expect(401);
    await request(f.app).post('/api/v1/auth/refresh').set('Cookie', initial.cookie).send({}).expect(401);
    await db('users').insert(user);
  });
});
