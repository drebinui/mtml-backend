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
import * as globalRole from '../../src/database/migrations/20261115000000_add_super_admin_role';
import { AuthService } from '../../src/modules/auth/auth.service';
import * as authRepository from '../../src/modules/auth/auth.repository';
import { UsersService } from '../../src/modules/users/users.service';
import { UsersRepository } from '../../src/modules/users/users.repository';
import { OrganizationsRepository } from '../../src/modules/organizations/organizations.repository';
import { verifyPassword } from '../../src/modules/auth/password';
import { captureLogs } from '../helpers/log-capture';

const databaseUrl = process.env.TEST_DATABASE_URL;
const secret = 'test-only-access-secret-32-characters-long';
const input = { organizationName: '  New Company  ', email: ' ADMIN@example.com ',
  firstName: ' Alice ', lastName: ' Smith ', password: '  strong signup password  ' };

describe.skipIf(!databaseUrl)('company administrator signup with PostgreSQL', { timeout: 20000 }, () => {
  let db: Knex;
  const schema = `signup_test_${randomUUID().replaceAll('-', '')}`;

  function fixture() {
    const logs = captureLogs();
    const service = new AuthService(db, secret);
    const app = createApp(logs.logger, async () => true, { service, secureCookie: false }, { users: new UsersService(db) });
    return { app, service, logs };
  }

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
      for (const migration of [organizations, users, tokens, globalRole]) await migration.up(trx);
    });
  });
  beforeEach(async () => {
    await db('refresh_tokens').delete();
    await db('users').delete();
    await db('organizations').delete();
  });
  afterAll(async () => {
    if (db) {
      try { await db.schema.dropSchemaIfExists(schema, true); }
      finally { await db.destroy(); }
    }
  });

  it('atomically creates a company, a company admin and a usable session with safe password storage', async () => {
    const f = fixture();
    const browser = request.agent(f.app);
    const response = await browser.post('/api/v1/auth/signup').send(input).expect(201);
    const { organization, user, accessToken } = response.body.data;
    expect(organization).toMatchObject({ name: 'New Company', id: user.organizationId,
      createdAt: expect.any(String), updatedAt: expect.any(String) });
    expect(user).toMatchObject({ email: 'admin@example.com', firstName: 'Alice', lastName: 'Smith', role: 'admin' });
    const saved = await db('users').where({ id: user.id }).first();
    expect(await verifyPassword(input.password, saved.password_hash)).toBe(true);
    const claims = jwt.verify(accessToken, secret, { algorithms: ['HS256'], issuer: 'mtms', audience: 'mtms-api' }) as jwt.JwtPayload;
    expect(claims).toMatchObject({ sub: user.id, organizationId: organization.id, role: 'admin', token_use: 'access' });
    const refreshToken = response.headers['set-cookie']![0]!.split(';')[0]!.split('=')[1]!;
    expect(await db('refresh_tokens')).toMatchObject([{ user_id: user.id, family_id: claims.sid,
      token_hash: createHash('sha256').update(refreshToken).digest('hex') }]);
    await browser.get('/api/v1/users/me').auth(accessToken, { type: 'bearer' }).expect(200);
    await browser.post('/api/v1/auth/refresh').send({}).expect(200);
    await browser.post('/api/v1/auth/logout').send({}).expect(204);
    await browser.get('/api/v1/users/me').auth(accessToken, { type: 'bearer' }).expect(401);
    await request(f.app).post('/api/v1/auth/login').send({ email: 'admin@example.com', password: input.password }).expect(200);
    for (const value of [input.password, saved.password_hash, accessToken, refreshToken]) expect(f.logs.output()).not.toContain(value);
    expect(response.text).not.toContain(saved.password_hash);
    expect(response.text).not.toContain(refreshToken);
  });

  it('creates a new company per signup and confines the resulting administrator to that company', async () => {
    const f = fixture();
    const first = await request(f.app).post('/api/v1/auth/signup').send(input).expect(201);
    const second = await request(f.app).post('/api/v1/auth/signup').send({ ...input, email: 'other@example.com' }).expect(201);
    const own = first.body.data, other = second.body.data;
    expect(own.organization.id).not.toBe(other.organization.id);
    expect(await db('organizations')).toHaveLength(2); // Organization names need not be unique.
    const list = await request(f.app).get('/api/v1/users').auth(own.accessToken, { type: 'bearer' }).expect(200);
    expect(list.body.data.pagination.total).toBe(1);
    expect(list.body.data.users[0].id).toBe(own.user.id);
    const management = { email: 'employee@example.com', password: input.password,
      firstName: 'Test', lastName: 'Employee', role: 'customer' };
    await request(f.app).post('/api/v1/users').auth(own.accessToken, { type: 'bearer' }).send(management).expect(201);
    await request(f.app).post('/api/v1/users').auth(own.accessToken, { type: 'bearer' })
      .send({ ...management, organizationId: other.organization.id }).expect(403);
    await request(f.app).post('/api/v1/users').auth(own.accessToken, { type: 'bearer' })
      .send({ ...management, role: 'super_admin' }).expect(403);
  });

  it('rejects existing email case-insensitively without leaving an extra company or session', async () => {
    const f = fixture();
    await request(f.app).post('/api/v1/auth/signup').send(input).expect(201);
    const conflict = await request(f.app).post('/api/v1/auth/signup')
      .send({ ...input, email: 'ADMIN@EXAMPLE.COM', organizationName: 'Must roll back' }).expect(409);
    expect(conflict.headers['set-cookie']).toBeUndefined();
    for (const table of ['organizations', 'users', 'refresh_tokens']) expect(await db(table)).toHaveLength(1);
  });

  it('handles simultaneous duplicate signup without orphan companies', async () => {
    const f = fixture();
    const responses = await Promise.all([1, 2].map(() => request(f.app).post('/api/v1/auth/signup').send(input)));
    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    for (const table of ['organizations', 'users', 'refresh_tokens']) expect(await db(table)).toHaveLength(1);
    expect(responses.find((response) => response.status === 409)!.headers['set-cookie']).toBeUndefined();
  });

  it.each(['organization', 'user', 'session'])('rolls back everything when %s persistence fails', async (stage) => {
    const f = fixture();
    if (stage === 'organization') {
      const create = OrganizationsRepository.prototype.create;
      vi.spyOn(OrganizationsRepository.prototype, 'create').mockImplementationOnce(async function (this: OrganizationsRepository, trx, name) {
        await create.call(this, trx, name);
        throw new Error('private-signup-failure');
      });
    } else if (stage === 'user') {
      const insert = UsersRepository.prototype.insert;
      vi.spyOn(UsersRepository.prototype, 'insert').mockImplementationOnce(async function (this: UsersRepository, trx, user) {
        await insert.call(this, trx, user);
        throw new Error('private-signup-failure');
      });
    } else {
      const save = authRepository.saveRefreshToken;
      vi.spyOn(authRepository, 'saveRefreshToken').mockImplementationOnce(async (trx, token) => {
        await save(trx, token);
        throw new Error('private-signup-failure');
      });
    }
    const response = await request(f.app).post('/api/v1/auth/signup').send(input).expect(500);
    for (const table of ['organizations', 'users', 'refresh_tokens']) expect(await db(table)).toHaveLength(0);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.text + f.logs.output()).not.toContain('private-signup-failure');
    expect(response.text + f.logs.output()).not.toContain(input.password);
  });
});
