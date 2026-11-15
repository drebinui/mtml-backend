import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ReferenceCache } from '../../src/cache/reference-cache';
import { MemoryReferenceStore } from '../helpers/reference-store';
import { captureLogs } from '../helpers/log-capture';

const organizationId = randomUUID();
const schema = z.object({ count: z.number() }).strict();
const filter = { page: 1, pageSize: 20 };

function fixture(ttlSeconds = 300) {
  const store = new MemoryReferenceStore();
  const logs = captureLogs('warn');
  const options = { namespace: 'mtms:test:reference:v1', ttlSeconds, timeoutMs: 20 };
  const cache = new ReferenceCache(store, options, logs.logger);
  const load = vi.fn(async () => ({ count: 1 }));
  const read = (overrides: Partial<Parameters<typeof cache.remember<{ count: number }>>[0]> = {}) =>
    cache.remember({ resource: 'carriers', organizationId, filter, schema, load, ...overrides });
  return { store, logs, options, cache, load, read };
}

afterEach(() => vi.useRealTimers());

describe('reference cache', () => {
  it('loads on a miss and reuses a serialized, validated result', async () => {
    const f = fixture();
    const result = await f.read();
    expect(await f.read()).toEqual(result);
    expect(await f.read()).not.toBe(result);
    expect(f.load).toHaveBeenCalledTimes(1);
    expect([...f.store.entries.keys()].every((key) => key.startsWith('mtms:test:reference:v1:carriers:'))).toBe(true);
  });

  it('keys include organizations, resources, every filter, pagination and deployment namespace', async () => {
    const f = fixture();
    for (const input of [{}, { organizationId: randomUUID() }, { resource: 'locations' as const },
      { filter: { ...filter, page: 2 } }, { filter: { ...filter, pageSize: 1 } },
      { filter: { ...filter, transportMode: 'ROAD' } }, { filter: { ...filter, transportMode: 'AIR' } }]) {
      await f.read(input);
    }
    const anotherDeployment = new ReferenceCache(f.store, { ...f.options, namespace: 'mtms:dev:reference:v1' }, f.logs.logger);
    await anotherDeployment.remember({ resource: 'carriers', organizationId, filter, schema, load: f.load });
    expect(f.load).toHaveBeenCalledTimes(8);
  });

  it('canonicalizes parameter order and omitted optional filters', async () => {
    const f = fixture();
    await f.read();
    await f.read({ filter: { transportMode: undefined, pageSize: 20, page: 1 } });
    expect(f.load).toHaveBeenCalledTimes(1);
  });

  it('expires pages and metadata instead of reusing an expired result', async () => {
    vi.useFakeTimers();
    const f = fixture(2);
    await f.read();
    f.load.mockResolvedValue({ count: 2 });
    await vi.advanceTimersByTimeAsync(2001);
    expect(await f.read()).toEqual({ count: 2 });
    expect(f.load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(4001);
    await f.read();
    expect(f.load).toHaveBeenCalledTimes(3);
    expect([...f.store.entries.values()].every((entry) => entry.expiresAt <= Date.now() + 4000)).toBe(true);
  });

  it('invalidates all pages and filters for only the mutated resource and organization across instances', async () => {
    const f = fixture();
    const otherId = randomUUID();
    await f.read();
    await f.read({ filter: { ...filter, page: 2 } });
    await f.read({ filter: { ...filter, transportMode: 'AIR' } });
    await f.read({ organizationId: otherId });
    await f.read({ resource: 'locations' });
    const otherProcess = new ReferenceCache(f.store, f.options, f.logs.logger);
    await otherProcess.invalidate('carriers', organizationId);
    await f.read();
    await f.read({ filter: { ...filter, page: 2 } });
    await f.read({ filter: { ...filter, transportMode: 'AIR' } });
    await f.read({ organizationId: otherId });
    await f.read({ resource: 'locations' });
    expect(f.load).toHaveBeenCalledTimes(8);
  });

  it('invalidates shared catalogs for every organization without touching the other resource', async () => {
    const f = fixture();
    const otherId = randomUUID();
    await f.read();
    await f.read({ organizationId: otherId });
    await f.read({ resource: 'locations' });
    await f.cache.invalidateShared('carriers');
    await f.read();
    await f.read({ organizationId: otherId });
    await f.read({ resource: 'locations' });
    expect(f.load).toHaveBeenCalledTimes(5);
  });

  it('does not let an in-flight old snapshot repopulate the active cache after invalidation', async () => {
    const f = fixture();
    let resolve!: (value: { count: number }) => void;
    let entered!: () => void;
    const started = new Promise<void>((done) => { entered = done; });
    const pending = f.read({ load: () => { entered(); return new Promise((done) => { resolve = done; }); } });
    await started;
    await f.cache.invalidate('carriers', organizationId);
    f.load.mockResolvedValue({ count: 2 });
    expect(await f.read()).toEqual({ count: 2 });
    resolve({ count: 1 });
    expect(await pending).toEqual({ count: 1 });
    expect(await f.read()).toEqual({ count: 2 });
    expect(f.load).toHaveBeenCalledTimes(1);
  });

  it('handles concurrent first reads with one shared generation', async () => {
    const f = fixture();
    await Promise.all([f.read(), f.read()]);
    f.load.mockClear();
    await f.read();
    expect(f.load).not.toHaveBeenCalled();
  });

  it.each(['invalid-json', 'invalid-shape'])('replaces %s with a fresh database result', async (kind) => {
    const f = fixture();
    await f.read();
    const entry = [...f.store.entries.values()].find((value) => value.value.startsWith('{'))!;
    entry.value = kind === 'invalid-json' ? '{private-invalid-json' : '{"count":"private-invalid-shape"}';
    expect(await f.read()).toEqual({ count: 1 });
    expect(f.load).toHaveBeenCalledTimes(2);
    expect(f.logs.output()).not.toContain('private-invalid');
  });

  it.each(['disabled', 'offline'])('bypasses Redis when %s', async (mode) => {
    const f = fixture(mode === 'disabled' ? 0 : 300);
    if (mode === 'offline') f.store.isReady = false;
    const get = vi.spyOn(f.store, 'get'), set = vi.spyOn(f.store, 'set');
    await f.read();
    await f.read();
    await f.cache.invalidate('carriers', organizationId);
    expect(f.load).toHaveBeenCalledTimes(2);
    expect(get).not.toHaveBeenCalled();
    expect(set).not.toHaveBeenCalled();
  });

  it('falls back after read failures and preserves successful mutations when invalidation fails', async () => {
    const f = fixture();
    vi.spyOn(f.store, 'get').mockRejectedValue(new Error('private-redis-credentials'));
    expect(await f.read()).toEqual({ count: 1 });
    vi.spyOn(f.store, 'set').mockRejectedValue(new Error('private-redis-credentials'));
    await expect(f.cache.invalidate('carriers', organizationId)).resolves.toBeUndefined();
    expect(f.logs.output()).not.toContain('private-redis-credentials');
  });

  it('returns PostgreSQL results even when filling the cache fails', async () => {
    const f = fixture();
    await f.read();
    for (const [key, entry] of f.store.entries) if (entry.value.startsWith('{')) f.store.entries.delete(key);
    vi.spyOn(f.store, 'set').mockRejectedValue(new Error('Write failed'));
    expect(await f.read()).toEqual({ count: 1 });
    expect(f.load).toHaveBeenCalledTimes(2);
  });

  it('does not cache database failures', async () => {
    const f = fixture();
    f.load.mockRejectedValueOnce(new Error('Database unavailable'));
    await expect(f.read()).rejects.toThrow('Database unavailable');
    expect(await f.read()).toEqual({ count: 1 });
    expect(f.load).toHaveBeenCalledTimes(2);
  });

  it('bounds a hung Redis read and aborts queued work before falling back', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const get = vi.spyOn(f.store, 'get').mockImplementation(() => new Promise(() => {}));
    const result = f.read();
    await vi.advanceTimersByTimeAsync(21);
    expect(await result).toEqual({ count: 1 });
    expect(get.mock.calls[0]![1].aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds a hung invalidation without failing a completed write', async () => {
    vi.useFakeTimers();
    const f = fixture();
    vi.spyOn(f.store, 'set').mockImplementation(() => new Promise(() => {}));
    const invalidation = f.cache.invalidate('locations', organizationId);
    await vi.advanceTimersByTimeAsync(21);
    await expect(invalidation).resolves.toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
