import { randomUUID } from 'node:crypto';
import { createClient, type RedisClientType } from 'redis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ReferenceCache } from '../../src/cache/reference-cache';
import { createRedisReferenceStore } from '../../src/cache/redis-reference-store';
import { captureLogs } from '../helpers/log-capture';

const redisUrl = process.env.TEST_REDIS_URL;
const schema = z.object({ count: z.number() }).strict();

describe.skipIf(!redisUrl)('reference cache with Redis', () => {
  let client: RedisClientType;
  const written = new Set<string>();

  beforeAll(async () => {
    const url = new URL(redisUrl!);
    if (!['redis:', 'rediss:'].includes(url.protocol)
      || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.pathname !== '/15' || url.search || url.hash) {
      throw new Error('Redis tests require a dedicated loopback Redis database 15.');
    }
    client = createClient({ url: redisUrl!, disableOfflineQueue: true,
      socket: { connectTimeout: 2000, reconnectStrategy: false } });
    client.on('error', () => {});
    await client.connect();
  });

  afterEach(async () => {
    if (client?.isReady && written.size) await client.del([...written]);
    written.clear();
  });
  afterAll(async () => { if (client?.isOpen) client.destroy(); });

  function fixture(ttlSeconds = 30) {
    const store = createRedisReferenceStore(client);
    const cache = new ReferenceCache({
      get isReady() { return store.isReady; },
      get: (key, signal) => store.get(key, signal),
      set: (key, value, options, signal) => {
        written.add(key);
        return store.set(key, value, options, signal);
      },
    }, { namespace: `mtms:test:${randomUUID()}:reference:v1`, ttlSeconds, timeoutMs: 1000 }, captureLogs().logger);
    const organizationId = randomUUID();
    const load = vi.fn(async () => ({ count: 1 }));
    const read = () => cache.remember({ resource: 'locations', organizationId,
      filter: { page: 1, pageSize: 20 }, schema, load });
    return { cache, organizationId, load, read };
  }

  it('uses real Redis TTLs and invalidates cached pages after mutations', async () => {
    const f = fixture();
    await f.read();
    await f.read();
    expect(f.load).toHaveBeenCalledTimes(1);
    for (const key of written) {
      const ttl = await client.ttl(key);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(key.endsWith(':generation') ? 60 : 30);
    }
    f.load.mockResolvedValue({ count: 2 });
    await f.cache.invalidate('locations', f.organizationId);
    expect(await f.read()).toEqual({ count: 2 });
    expect(f.load).toHaveBeenCalledTimes(2);
  });

  it('reloads after real expiration', async () => {
    const f = fixture(1);
    await f.read();
    const page = [...written].find((key) => !key.endsWith(':generation'))!;
    await vi.waitFor(async () => expect(await client.exists(page)).toBe(0), { timeout: 2500, interval: 50 });
    f.load.mockResolvedValue({ count: 2 });
    expect(await f.read()).toEqual({ count: 2 });
    expect(f.load).toHaveBeenCalledTimes(2);
  });

  it('repairs invalid Redis data and handles concurrent initialization with SET NX', async () => {
    const f = fixture();
    await Promise.all([f.read(), f.read()]);
    f.load.mockClear();
    await f.read();
    expect(f.load).not.toHaveBeenCalled();
    const page = [...written].find((key) => !key.endsWith(':generation'))!;
    await client.set(page, 'broken-json', { EX: 30 });
    expect(await f.read()).toEqual({ count: 1 });
    expect(f.load).toHaveBeenCalledTimes(1);
  });

  it('uses a new namespace generation when metadata is evicted while old pages remain', async () => {
    const f = fixture();
    await f.read();
    const generation = [...written].find((key) => key.includes(f.organizationId) && key.endsWith(':generation'))!;
    await client.del(generation);
    f.load.mockResolvedValue({ count: 2 });
    expect(await f.read()).toEqual({ count: 2 });
  });
});
