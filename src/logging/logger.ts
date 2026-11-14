import pino, { type DestinationStream, type Logger } from 'pino';
import type { Env } from '../config/env-schema';

const sensitiveKeys = new Set([
  'authorization', 'cookie', 'setcookie', 'password', 'passwordhash',
  'accesstoken', 'refreshtoken', 'token', 'tokenhash', 'apikey', 'secret',
  'jwtaccesssecret', 'jwtrefreshsecret', 'openrouteserviceapikey',
  'aerodataboxapikey', 'databaseurl', 'redisurl', 'connectionstring',
]);

export function serializeError(error: unknown): Record<string, unknown> {
  if (!error || typeof error !== 'object') return { type: 'UnknownError' };
  const value = error as { name?: unknown; type?: unknown; code?: unknown; stack?: unknown };
  const type = typeof value.name === 'string' ? value.name : value.type;
  return {
    type: typeof type === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(type) ? type : 'Error',
    ...(typeof value.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(value.code)
      ? { code: value.code } : {}),
    // Error messages, causes and provider payloads may contain secrets or SQL.
    ...(typeof value.stack === 'string' ? {
      stack: value.stack.split('\n').filter((line) => /^\s+at /.test(line))
        .map((line) => line.replace(/[a-z][a-z0-9+.-]*:\/\/[^\s)]+/gi, '[REDACTED_URL]')).join('\n'),
    } : {}),
  };
}

function sanitize(value: unknown, seen = new WeakSet<object>(), depth = 0): unknown {
  if (value instanceof Error) return serializeError(value);
  if (!value || typeof value !== 'object') return value;
  // HTTP objects are handled by dedicated allowlist serializers.
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype
    && Object.getPrototypeOf(value) !== null) return value;
  if (depth > 15) return '[Truncated]';
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  const result = Array.isArray(value)
    ? value.map((item) => sanitize(item, seen, depth + 1))
    : Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
      sensitiveKeys.has(key.replace(/[-_]/g, '').toLowerCase())
        ? '[REDACTED]' : sanitize(item, seen, depth + 1),
    ]));
  seen.delete(value);
  return result;
}

export function createLogger(
  config: Pick<Env, 'LOG_LEVEL' | 'APP_ENV'> = { LOG_LEVEL: 'info', APP_ENV: 'local' },
  destination?: DestinationStream,
): Logger {
  const options: pino.LoggerOptions = {
    level: config.LOG_LEVEL,
    base: { service: 'mtms-backend', appEnv: config.APP_ENV },
    timestamp: pino.stdTimeFunctions.isoTime,
    hooks: {
      logMethod(args, method) {
        if (args[0] instanceof Error) {
          args[0] = { err: serializeError(args[0]) };
          if (args.length === 1) args.push('Application error');
        } else if (args[0] && typeof args[0] === 'object' && 'err' in args[0]) {
          args[0] = { ...args[0], err: serializeError(args[0].err) };
          if (args.length === 1) args.push('Application error');
        }
        method.apply(this, args);
      },
    },
    formatters: {
      log: (object) => sanitize(object) as Record<string, unknown>,
      bindings: (bindings) => sanitize(bindings) as Record<string, unknown>,
    },
    serializers: { err: serializeError },
  };
  const logger = destination ? pino(options, destination) : pino(options);
  // Pino resets binding formatters for children; sanitize before binding instead.
  const child = logger.child;
  logger.child = function <ChildLevels extends string = never>(
    this: Logger, bindings: pino.Bindings, childOptions?: pino.ChildLoggerOptions<ChildLevels>,
  ): pino.Logger<ChildLevels> {
    return Reflect.apply(child, this, [sanitize(bindings), childOptions]) as pino.Logger<ChildLevels>;
  };
  return logger;
}
