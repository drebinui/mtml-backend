import knex, { type Knex } from 'knex';
import { createHash, randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app';
import { parseEnv } from '../../src/config/env-schema';
import { createDatabaseConfig } from '../../src/database/config';
import * as organizations from '../../src/database/migrations/20261114000000_create_organizations';
import * as users from '../../src/database/migrations/20261114000001_create_users';
import * as tokens from '../../src/database/migrations/20261114000009_create_refresh_tokens';
import { AuthService } from '../../src/modules/auth/auth.service';
import { BootstrapService } from '../../src/modules/auth/bootstrap.service';
import { captureLogs } from '../helpers/log-capture';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
const password = 'test password with spaces';

describe.skipIf(!databaseUrl)('login with PostgreSQL', { timeout: 20000 }, () => {
  let db: Knex;
  const schema = `login_test_${randomUUID().replaceAll('-', '')}`;
  let userId: string;
  let organizationId: string;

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
});
