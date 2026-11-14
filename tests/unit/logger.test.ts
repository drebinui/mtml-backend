import { describe, expect, it } from 'vitest';
import { captureLogs } from '../helpers/log-capture';

describe('structured logging', () => {
  it('writes JSON with service, environment, time and level filtering', () => {
    const logs = captureLogs('warn');
    logs.logger.info('Hidden info event');
    logs.logger.warn({ operation: 'connect' }, 'Connection delayed');
    expect(logs.entries()).toEqual([expect.objectContaining({
      service: 'mtms-backend', appEnv: 'local', level: 40,
      msg: 'Connection delayed', operation: 'connect', time: expect.any(String),
    })]);
  });

  it('redacts sensitive fields recursively including arrays and child bindings', () => {
    const logs = captureLogs();
    const secret = 'never-write-this-value';
    logs.logger.child({ authorization: secret, context: { refresh_token: secret } }).info({
      password: secret,
      headers: { Authorization: secret, Cookie: secret, 'set-cookie': secret },
      data: [{ nested: { password_hash: secret, apiKey: secret } }],
      config: { DATABASE_URL: secret, REDIS_URL: secret, JWT_ACCESS_SECRET: secret },
    }, 'Redaction check');
    expect(logs.output()).not.toContain(secret);
    expect(logs.output()).toContain('[REDACTED]');
    expect(logs.entries()).toHaveLength(1);
  });

  it('logs safe error metadata without messages, causes or provider payloads', () => {
    const logs = captureLogs();
    const secret = 'sensitive-provider-value';
    const error = Object.assign(new Error(`Provider rejected ${secret}`, {
      cause: new Error(secret),
    }), { code: 'ECONNREFUSED', body: secret, query: secret });
    logs.logger.error({ err: error }, 'External request failed');
    expect(logs.entries()[0]).toMatchObject({
      err: { type: 'Error', code: 'ECONNREFUSED', stack: expect.any(String) },
    });
    expect(logs.output()).not.toContain(secret);
    expect(logs.output()).not.toContain('Provider rejected');
  });

  it('handles circular data and respects silent mode', () => {
    const logs = captureLogs();
    const context: Record<string, unknown> = {};
    context.self = context;
    logs.logger.info({ context }, 'Circular context');
    expect(logs.output()).toContain('[Circular]');
    const silent = captureLogs('silent');
    silent.logger.fatal('Hidden');
    expect(silent.output()).toBe('');
  });

  it('does not use an error message as the implicit log message', () => {
    const logs = captureLogs();
    logs.logger.error(new Error('implicit-secret'));
    logs.logger.error({ err: new Error('implicit-secret') });
    expect(logs.entries()).toHaveLength(2);
    expect(logs.output()).not.toContain('implicit-secret');
  });
});
