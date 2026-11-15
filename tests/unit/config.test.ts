import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseEnv } from '../../src/config/env-schema';
import { loadEnv } from '../../src/config/load-env';

const connections = {
  DATABASE_URL: 'postgresql://user:password@localhost:5433/test',
  REDIS_URL: 'redis://localhost:6379',
};

describe('environment validation', () => {
  it('accepts the committed example without accessing external services', () => {
    const env = parseEnv(parse(readFileSync(join(process.cwd(), '.env.example'))));
    expect(env).toMatchObject({
      NODE_ENV: 'development', APP_ENV: 'local', PORT: 3000,
      REFERENCE_CACHE_TTL_SECONDS: 300, CACHE_COMMAND_TIMEOUT_MS: 200,
      DATABASE_URL: 'postgresql://mtms:mtms_local_password@127.0.0.1:5433/mtms_local',
      REDIS_URL: 'redis://127.0.0.1:6379',
    });
    expect(env.JWT_ACCESS_SECRET).toBeUndefined();
    expect(env.JWT_REFRESH_SECRET).toBeUndefined();
  });

  it('uses defaults and returns a numeric port', () => {
    expect(parseEnv(connections)).toMatchObject({
      NODE_ENV: 'development', APP_ENV: 'local', PORT: 3000,
    });
    expect(parseEnv({ ...connections, PORT: '4000' }).PORT).toBe(4000);
  });

  it('trusts no proxies by default and accepts explicit IPv4/IPv6 addresses', () => {
    expect(parseEnv(connections).TRUST_PROXY_IPS).toEqual([]);
    expect(parseEnv({ ...connections, TRUST_PROXY_IPS: '  ' }).TRUST_PROXY_IPS).toEqual([]);
    expect(parseEnv({ ...connections, TRUST_PROXY_IPS: '172.30.88.2, ::1' }).TRUST_PROXY_IPS)
      .toEqual(['172.30.88.2', '::1']);
  });

  it.each(['true', '1', 'loopback', '0.0.0.0/0', 'caddy', '172.30.88.2,', 'not-an-ip'])
    ('rejects proxy configuration other than explicit IPs: %s', (value) => {
      expect(() => parseEnv({ ...connections, TRUST_PROXY_IPS: value })).toThrow('TRUST_PROXY_IPS');
    });

  it.each([
    ['NODE_ENV', 'invalid'], ['APP_ENV', 'staging'],
    ['LOG_LEVEL', 'verbose'],
    ['STARTUP_TIMEOUT_MS', '0'], ['SHUTDOWN_TIMEOUT_MS', '-1'],
    ['READINESS_TIMEOUT_MS', '0'],
    ['REDIS_CONNECTION_TIMEOUT_MS', 'invalid'],
    ['REFERENCE_CACHE_TTL_SECONDS', '-1'], ['REFERENCE_CACHE_TTL_SECONDS', '86401'],
    ['REFERENCE_CACHE_TTL_SECONDS', '1.5'], ['CACHE_COMMAND_TIMEOUT_MS', '0'],
    ['PORT', ''], ['PORT', '0'], ['PORT', '65536'],
    ['PORT', '3.5'], ['PORT', 'Infinity'],
    ['DATABASE_URL', 'https://localhost/db'],
    ['DATABASE_URL', 'not-a-url'],
    ['REDIS_URL', 'postgresql://localhost/db'],
    ['JWT_ACCESS_SECRET', 'short'], ['JWT_REFRESH_SECRET', 'short'],
    ['DB_POOL_MIN', '-1'], ['DB_POOL_MAX', '0'],
    ['DB_CONNECTION_TIMEOUT_MS', '0'], ['DB_ACQUIRE_TIMEOUT_MS', 'abc'],
    ['DB_IDLE_TIMEOUT_MS', '1.5'], ['DB_STATEMENT_TIMEOUT_MS', '0'],
    ['DB_IDLE_TRANSACTION_TIMEOUT_MS', '2147483648'],
  ])('rejects invalid %s (%s)', (key, value) => {
    expect(() => parseEnv({ ...connections, [key]: value })).toThrow(key);
  });

  it('reports all missing connections without exposing values', () => {
    expect(() => parseEnv({})).toThrow('DATABASE_URL, REDIS_URL');
    const secretValue = 'https://user:private-password@host/db';
    expect(() => parseEnv({ ...connections, DATABASE_URL: secretValue }))
      .toThrow(/^Invalid environment configuration\. Check: DATABASE_URL$/);
  });

  it('accepts TLS URLs and empty optional settings', () => {
    const env = parseEnv({
      ...connections, REDIS_URL: 'rediss://localhost:6380',
      JWT_ACCESS_SECRET: '', JWT_REFRESH_SECRET: '',
      OPENROUTESERVICE_API_KEY: '', AERODATABOX_API_KEY: '',
    });
    expect(env.JWT_ACCESS_SECRET).toBeUndefined();
    expect(env.AERODATABOX_API_KEY).toBeUndefined();
  });

  it('rejects a pool minimum greater than its maximum', () => {
    expect(() => parseEnv({ ...connections, DB_POOL_MIN: '11', DB_POOL_MAX: '10' }))
      .toThrow('DB_POOL_MIN');
  });

  it.each(['0', '86400'])('accepts reference cache TTL boundary %s', (ttl) => {
    expect(parseEnv({ ...connections, REFERENCE_CACHE_TTL_SECONDS: ttl }).REFERENCE_CACHE_TTL_SECONDS).toBe(Number(ttl));
  });

  it.each(['1', '65535'])('accepts valid port boundary %s', (port) => {
    expect(parseEnv({ ...connections, PORT: port }).PORT).toBe(Number(port));
  });
});

describe('environment file loading', () => {
  const directories: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of directories.splice(0)) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  function fixture() {
    const directory = mkdtempSync(join(tmpdir(), 'mtms-env-'));
    directories.push(directory);
    const file = join(directory, '.env.local');
    writeFileSync(file, `DATABASE_URL=${connections.DATABASE_URL}\nREDIS_URL=${connections.REDIS_URL}\nPORT=4000\n`);
    return { directory, file };
  }

  it('loads .env.local by default without overriding process values', () => {
    const { directory } = fixture();
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
    expect(loadEnv({ PORT: '5000' })).toMatchObject({ ...connections, PORT: 5000 });
  });

  it('supports an explicitly selected file', () => {
    expect(loadEnv({ ENV_FILE: fixture().file, APP_ENV: 'dev' }).PORT).toBe(4000);
  });

  it.each(['dev', 'prod'])('does not automatically load .env.local in %s', (appEnv) => {
    const { directory } = fixture();
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
    expect(() => loadEnv({ APP_ENV: appEnv })).toThrow('DATABASE_URL, REDIS_URL');
  });

  it('uses injected production configuration even when a local file exists', () => {
    const { directory } = fixture();
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
    expect(loadEnv({
      ...connections, NODE_ENV: 'production', APP_ENV: 'prod', PORT: '8080',
    })).toMatchObject({ ...connections, NODE_ENV: 'production', APP_ENV: 'prod', PORT: 8080 });
  });

  it('allows injected local configuration without a file', () => {
    const directory = mkdtempSync(join(tmpdir(), 'mtms-env-'));
    directories.push(directory);
    vi.spyOn(process, 'cwd').mockReturnValue(directory);
    expect(loadEnv({ ...connections }).PORT).toBe(3000);
  });

  it('rejects a missing explicitly selected file', () => {
    expect(() => loadEnv({ ...connections, ENV_FILE: join(fixture().directory, 'missing') }))
      .toThrow('Unable to load environment configuration file');
  });
});
