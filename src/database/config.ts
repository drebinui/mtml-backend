import type { Knex } from 'knex';
import { join } from 'node:path';
import type { Env } from '../config/env-schema';

export function createDatabaseConfig(env: Env): Knex.Config {
  return {
    client: 'pg',
    connection: {
      connectionString: env.DATABASE_URL,
      connectionTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
      statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
      idle_in_transaction_session_timeout: env.DB_IDLE_TRANSACTION_TIMEOUT_MS,
      application_name: `mtms-${env.APP_ENV}`,
      options: '-c timezone=UTC',
    },
    acquireConnectionTimeout: env.DB_ACQUIRE_TIMEOUT_MS,
    pool: {
      min: env.DB_POOL_MIN,
      max: env.DB_POOL_MAX,
      idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
      createTimeoutMillis: env.DB_CONNECTION_TIMEOUT_MS,
    },
    migrations: {
      directory: join(__dirname, 'migrations'),
      tableName: 'knex_migrations',
      extension: 'ts',
      loadExtensions: ['.js'],
    },
  };
}
