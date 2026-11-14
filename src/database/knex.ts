import knex from 'knex';
import { env } from '../config/env';
import { createDatabaseConfig } from './config';
import { logger } from '../logging';

export const db = knex({
  ...createDatabaseConfig(env),
  log: {
    warn: (error: unknown) => logger.warn({ err: error }, 'Database warning'),
    error: (error: unknown) => logger.error({ err: error }, 'Database error'),
    deprecate: () => logger.warn('Deprecated database API used'),
    debug: () => logger.debug('Database debug event'),
  },
});
