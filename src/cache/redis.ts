import { createClient } from 'redis';
import { env } from '../config/env';
import { logger } from '../logging';

export const redis = createClient({
  url: env.REDIS_URL,
  socket: { connectTimeout: env.REDIS_CONNECTION_TIMEOUT_MS },
  disableOfflineQueue: true,
});

redis.on('error', (error) => {
  logger.error({ err: error }, 'Redis connection error');
});

export async function connectRedis(): Promise<void> {
  if (!redis.isOpen) {
    await redis.connect();
  }
}

export function forceCloseRedis(): void {
  if (redis.isOpen) redis.destroy();
}

export async function closeRedis(): Promise<void> {
  if (!redis.isOpen) return;
  if (redis.isReady) await redis.close();
  else forceCloseRedis();
}
