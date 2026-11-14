import knex, { type Knex } from 'knex';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env-schema';
import { createDatabaseConfig } from '../../src/database/config';

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)('PostgreSQL foundation', () => {
  let db: Knex;

  beforeAll(() => {
    const url = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !url.pathname.endsWith('_test')) {
      throw new Error('Integration tests require a local dedicated database ending in _test.');
    }

    const env = parseEnv({
      NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: databaseUrl!,
      REDIS_URL: 'redis://localhost:6379', DB_STATEMENT_TIMEOUT_MS: '100',
    });
    db = knex(createDatabaseConfig(env));
  });

  afterAll(async () => {
    if (db) await db.destroy();
  });

  it('connects and applies PostgreSQL session timeouts', async () => {
    const result = await db.raw("SELECT current_setting('statement_timeout') AS statement, current_setting('idle_in_transaction_session_timeout') AS idle");
    expect(result.rows[0]).toEqual({ statement: '100ms', idle: '30s' });
  });

  it('cancels a slow query and keeps the connection usable', async () => {
    await expect(db.raw('SELECT pg_sleep(0.3)')).rejects.toMatchObject({ code: '57014' });
    expect((await db.raw('SELECT 1 AS value')).rows[0].value).toBe(1);
  });

  it('initializes migration metadata and can run repeatedly without migrations', async () => {
    const [, applied] = await db.migrate.latest();
    expect(applied).toEqual([]);
    expect(await db.schema.hasTable('knex_migrations')).toBe(true);
    const [, appliedAgain] = await db.migrate.latest();
    expect(appliedAgain).toEqual([]);
  });
});
