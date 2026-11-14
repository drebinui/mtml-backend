import knex from 'knex';
import { loadEnv } from '../../config/load-env';
import { createDatabaseConfig } from '../../database/config';
import { assertLocalBootstrap, parseBootstrapArgs, readBootstrapPassword } from './bootstrap-command';
import { BootstrapAlreadyCompletedError, BootstrapService } from './bootstrap.service';

async function main(): Promise<void> {
  try {
    const env = loadEnv();
    assertLocalBootstrap(env);
    const input = parseBootstrapArgs(process.argv.slice(2));
    if (process.stdin.isTTY) {
      throw new Error('Supply the password through piped stdin; interactive input would expose it. See docs/AUTH.md.');
    }
    const password = await readBootstrapPassword(process.stdin);
    // Do not use query logging here: database errors can contain password hashes and bindings.
    const db = knex({ ...createDatabaseConfig(env), log: {
      warn: () => {}, error: () => {}, deprecate: () => {}, debug: () => {},
    } });
    try {
      const result = await new BootstrapService(db).createFirstAdmin({ ...input, password });
      process.stdout.write(`Created organization ${result.organizationId} and administrator ${result.userId}.\n`);
    } catch (error) {
      if (error instanceof BootstrapAlreadyCompletedError
        || (error instanceof Error && error.message.startsWith('Invalid bootstrap input.'))) {
        throw error;
      }
      throw new Error('Bootstrap failed. Check local database availability and applied migrations.');
    } finally {
      await db.destroy();
    }
  } catch (error) {
    // Do not print parseArgs errors: they may echo an accidentally supplied password argument.
    const code = (error as NodeJS.ErrnoException).code;
    const message = typeof code === 'string' && code.startsWith('ERR_PARSE_ARGS')
      ? 'Invalid command arguments. See docs/AUTH.md; passwords must be supplied via stdin.'
      : error instanceof Error ? error.message : 'Bootstrap failed.';
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}

void main();
