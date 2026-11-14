import dotenv from 'dotenv';
import { resolve } from 'node:path';
import { parseEnv, type Env } from './env-schema';

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const explicitFile = source.ENV_FILE;
  const isLocal = (source.APP_ENV ?? 'local') === 'local';

  if (explicitFile !== undefined || isLocal) {
    const result = dotenv.config({
      path: resolve(process.cwd(), explicitFile ?? '.env.local'),
      processEnv: source,
      override: false,
      quiet: true,
    });

    if (result.error) {
      const code = (result.error as NodeJS.ErrnoException).code;
      if (explicitFile !== undefined || code !== 'ENOENT') {
        throw new Error('Unable to load environment configuration file. Check ENV_FILE and file permissions.');
      }
    }
  }

  return parseEnv(source);
}
