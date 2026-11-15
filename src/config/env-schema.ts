import { z } from 'zod';
import { isIP } from 'node:net';

const optionalValue = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().trim().min(1).optional(),
);

const optionalSecret = z.preprocess(
  (value) => value === '' ? undefined : value,
  z.string().min(32).optional(),
);

const integerSetting = (minimum: number, fallback: number) => z.string()
  .regex(/^\d+$/).transform(Number)
  .pipe(z.number().int().min(minimum).max(2147483647)).default(fallback);

function connectionUrl(protocols: string[]) {
  return z.string().url().refine((value) => {
    try {
      const url = new URL(value);
      return protocols.includes(url.protocol) && url.hostname.length > 0;
    } catch {
      return false;
    }
  });
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  APP_ENV: z.enum(['local', 'dev', 'prod']).default('local'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY_IPS: z.string().default('').transform((value) => value.trim() === ''
    ? [] : value.split(',').map((ip) => ip.trim()))
    .pipe(z.array(z.string().refine((ip) => isIP(ip) !== 0)).max(16)),
  STARTUP_TIMEOUT_MS: integerSetting(1, 15000),
  SHUTDOWN_TIMEOUT_MS: integerSetting(1, 10000),
  READINESS_TIMEOUT_MS: integerSetting(1, 2000),
  PORT: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.number().int().min(1).max(65535)).default(3000),
  DATABASE_URL: connectionUrl(['postgres:', 'postgresql:']),
  DB_POOL_MIN: integerSetting(0, 0),
  DB_POOL_MAX: integerSetting(1, 10),
  DB_CONNECTION_TIMEOUT_MS: integerSetting(1, 5000),
  DB_ACQUIRE_TIMEOUT_MS: integerSetting(1, 10000),
  DB_IDLE_TIMEOUT_MS: integerSetting(1, 30000),
  DB_STATEMENT_TIMEOUT_MS: integerSetting(1, 15000),
  DB_IDLE_TRANSACTION_TIMEOUT_MS: integerSetting(1, 30000),
  REDIS_URL: connectionUrl(['redis:', 'rediss:']),
  REDIS_CONNECTION_TIMEOUT_MS: integerSetting(1, 5000),
  REFERENCE_CACHE_TTL_SECONDS: z.string().regex(/^\d+$/).transform(Number)
    .pipe(z.number().int().min(0).max(86400)).default(300),
  CACHE_COMMAND_TIMEOUT_MS: integerSetting(1, 200),
  JWT_ACCESS_SECRET: optionalSecret,
  JWT_REFRESH_SECRET: optionalSecret,
  OPENROUTESERVICE_API_KEY: optionalValue,
  AERODATABOX_API_KEY: optionalValue,
}).refine((value) => value.DB_POOL_MIN <= value.DB_POOL_MAX, {
  path: ['DB_POOL_MIN'],
  message: 'Must not exceed DB_POOL_MAX',
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => issue.path.join('.')))];
    throw new Error(`Invalid environment configuration. Check: ${fields.join(', ')}`);
  }

  return result.data;
}
