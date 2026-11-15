import type { RedisClientType } from 'redis';
import type { ReferenceCacheStore } from './reference-cache';

export function createRedisReferenceStore(client: RedisClientType): ReferenceCacheStore {
  return {
    get isReady() { return client.isReady; },
    get: (key, signal) => client.withAbortSignal(signal).get(key),
    set: (key, value, options, signal) => client.withAbortSignal(signal).set(key, value, options),
  };
}
