import type { Logger } from 'pino';

interface ReadinessOptions {
  isRunning: () => boolean;
  checkDatabase: () => Promise<unknown>;
  checkRedis: () => Promise<unknown>;
  timeoutMs: number;
  logger: Logger;
}

export function createReadinessCheck(options: ReadinessOptions): () => Promise<boolean> {
  let pending: Promise<boolean> | undefined;

  async function check(dependency: string, operation: () => Promise<unknown>): Promise<boolean> {
    try {
      const reply = await operation();
      if (dependency === 'redis' && reply !== 'PONG') return false;
      return true;
    } catch (error) {
      options.logger.warn({ err: error, dependency }, 'Readiness dependency check failed');
      return false;
    }
  }

  return async () => {
    if (!options.isRunning()) return false;

    if (!pending) {
      const checks = Promise.all([
        check('postgres', options.checkDatabase),
        check('redis', options.checkRedis),
      ]);
      pending = new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
          options.logger.warn('Readiness check timed out');
          resolve(false);
        }, options.timeoutMs);
        void checks.then((results) => {
          clearTimeout(timer);
          resolve(results.every(Boolean));
        });
      });
      // Keep the failed probe shared after timeout until its underlying operations
      // settle. Further requests must not accumulate more hung database/cache work.
      void Promise.all([checks, pending]).then(() => { pending = undefined; });
    }

    const ready = await pending;
    return ready && options.isRunning();
  };
}
