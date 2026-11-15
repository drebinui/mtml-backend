import knex, { type Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../../src/config/env-schema';
import { createDatabaseConfig } from '../../src/database/config';
import * as organizationsMigration from '../../src/database/migrations/20261114000000_create_organizations';
import * as usersMigration from '../../src/database/migrations/20261114000001_create_users';
import * as superAdminMigration from '../../src/database/migrations/20261115000000_add_super_admin_role';
import { BootstrapAlreadyCompletedError, BootstrapService } from '../../src/modules/auth/bootstrap.service';
import { UsersRepository } from '../../src/modules/users/users.repository';
import { verifyPassword } from '../../src/modules/auth/password';

const databaseUrl = process.env.TEST_DATABASE_URL;
const input = {
  organizationName: ' Initial organization ', email: ' ADMIN@Example.com ',
  firstName: ' Alice ', lastName: ' Admin ', password: '  bootstrap passphrase  ',
};

describe.skipIf(!databaseUrl)('first administrator bootstrap', { timeout: 20000 }, () => {
  let db: Knex;
  const schema = `bootstrap_test_${randomUUID().replaceAll('-', '')}`;

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !url.pathname.endsWith('_test') || url.searchParams.has('host')
      || url.searchParams.has('hostaddr')) {
      throw new Error('Integration tests require a local dedicated database ending in _test.');
    }
    const env = parseEnv({
      NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: databaseUrl!,
      REDIS_URL: 'redis://localhost:6379',
    });
    db = knex({ ...createDatabaseConfig(env), searchPath: [schema] });
    await db.schema.createSchema(schema);
    await db.transaction(async (trx) => {
      await organizationsMigration.up(trx);
      await usersMigration.up(trx);
      await superAdminMigration.up(trx);
    });
  });

  afterEach(async () => {
    if (db) {
      await db('users').delete();
      await db('organizations').delete();
    }
  });

  afterAll(async () => {
    if (db) {
      try {
        await db.schema.dropSchemaIfExists(schema, true);
      } finally {
        await db.destroy();
      }
    }
  });

  it('creates linked records with a verifiable password and refuses a repeated run', async () => {
    const service = new BootstrapService(db);
    const result = await service.createFirstAdmin(input);
    expect(Object.keys(result).sort()).toEqual(['organizationId', 'userId']);
    const user = await db('users').where({ id: result.userId }).first();
    expect(user).toMatchObject({
      organization_id: result.organizationId, email: 'admin@example.com',
      first_name: 'Alice', last_name: 'Admin', role: 'admin',
    });
    expect(await verifyPassword(input.password, user.password_hash)).toBe(true);
    expect(await db('organizations').where({ id: result.organizationId }).first('name'))
      .toEqual({ name: 'Initial organization' });
    await expect(service.createFirstAdmin(input)).rejects.toBeInstanceOf(BootstrapAlreadyCompletedError);
    expect(await db('organizations')).toHaveLength(1);
    expect(await db('users')).toHaveLength(1);
    expect((await db('users').first()).password_hash).toBe(user.password_hash);
  });

  it('refuses bootstrap when an organization exists without a user', async () => {
    await db('organizations').insert({ name: 'Existing' });
    await expect(new BootstrapService(db).createFirstAdmin(input))
      .rejects.toBeInstanceOf(BootstrapAlreadyCompletedError);
    expect(await db('users')).toHaveLength(0);
    expect(await db('organizations')).toHaveLength(1);
  });

  it('creates a global administrator only when that role is explicitly requested', async () => {
    const result = await new BootstrapService(db).createFirstAdmin({ ...input, role: 'super_admin' });
    expect((await db('users').where({ id: result.userId }).first()).role).toBe('super_admin');
  });

  it('rolls back both records when user creation fails', async () => {
    const users = new UsersRepository();
    const create = users.create.bind(users);
    vi.spyOn(users, 'create').mockImplementation(async (trx, user) => {
      await create(trx, user);
      throw new Error('Simulated failure after user insert');
    });
    await expect(new BootstrapService(db, undefined, users).createFirstAdmin(input))
      .rejects.toThrow('Simulated failure');
    expect(await db('organizations')).toHaveLength(0);
    expect(await db('users')).toHaveLength(0);
  });

  it('serializes concurrent attempts so exactly one administrator is created', async () => {
    const results = await Promise.allSettled([
      new BootstrapService(db).createFirstAdmin(input),
      new BootstrapService(db).createFirstAdmin({ ...input, email: 'second@example.com' }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(BootstrapAlreadyCompletedError);
    expect(await db('organizations')).toHaveLength(1);
    expect(await db('users')).toHaveLength(1);
  });

  it('rejects invalid input without exposing the supplied password or creating records', async () => {
    await expect(new BootstrapService(db).createFirstAdmin({ ...input, password: 'secret' }))
      .rejects.toThrow('Invalid bootstrap input. Check: password');
    expect(await db('organizations')).toHaveLength(0);
    expect(await db('users')).toHaveLength(0);
  });
});
