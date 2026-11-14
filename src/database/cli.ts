import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { db } from './knex';
import { logger } from '../logging';

async function main(): Promise<void> {
  const [command, name] = process.argv.slice(2);

  try {
    switch (command) {
      case 'check':
        await db.raw('SELECT 1');
        logger.info('PostgreSQL connection successful');
        break;
      case 'make':
        if (!name || !/^[a-z][a-z0-9_]*$/.test(name)) {
          throw new Error('Migration name must use lowercase letters, digits and underscores.');
        }
        logger.info({ migration: await db.migrate.make(name) }, 'Migration created');
        break;
      case 'latest':
      case 'status': {
        if (__filename.endsWith('.ts')) {
          throw new Error('Run migrations from compiled JavaScript using npm scripts.');
        }
        await mkdir(join(__dirname, 'migrations'), { recursive: true });
        if (command === 'latest') {
          const [batch, migrations] = await db.migrate.latest();
          logger.info({ batch, applied: migrations.length }, 'Migrations applied');
        } else {
          const [completed, pending] = await db.migrate.list();
          logger.info({ completed, pending }, 'Migration status');
        }
        break;
      }
      default:
        throw new Error('Expected command: check, make, latest or status.');
    }
  } catch (error) {
    logger.error({ err: error }, 'Database command failed');
    process.exitCode = 1;
  } finally {
    await db.destroy();
  }
}

void main();
