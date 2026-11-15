import type { Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Logger } from 'pino';
import { withTimeout } from './timeout';

interface LifecycleOptions {
  server: Server;
  logger: Logger;
  port: number;
  startupTimeoutMs: number;
  shutdownTimeoutMs: number;
  checkDatabase: () => Promise<unknown>;
  connectRedis: () => Promise<unknown>;
  checkRedis: () => Promise<unknown>;
  closeDatabase: () => Promise<void>;
  closeRedis: () => Promise<void>;
  forceCloseRedis: () => void;
  closeRealtime?: () => Promise<void>;
  exit: (code: number) => void;
}

type State = 'idle' | 'starting' | 'running' | 'stopping' | 'stopped';

export function createLifecycle(options: LifecycleOptions) {
  const { server, logger } = options;
  const sockets = new Set<Socket>();
  const startupAbort = new AbortController();
  let state: State = 'idle';
  let failed = false;
  let startPromise: Promise<void> | undefined;
  let shutdownPromise: Promise<void> | undefined;
  let resourceClosePromise: Promise<void> | undefined;

  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('error', (error) => {
    if (state === 'running') {
      logger.fatal({ err: error }, 'HTTP server failed');
      void shutdown('http-server-error', 1);
    }
  });

  function closeHttp(): Promise<void> {
    return new Promise((resolve, reject) => {
      server.close((error) => {
        if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      });
      server.closeIdleConnections();
    });
  }

  function closeResources(): Promise<void> {
    const close = async (dependency: string, operation: () => Promise<void>) => {
      try {
        await operation();
      } catch (error) {
        failed = true;
        logger.error({ err: error, dependency }, 'Dependency shutdown failed');
      }
    };
    resourceClosePromise ??= Promise.all([
      close('redis', options.closeRedis),
      close('postgres', options.closeDatabase),
    ]).then(() => {});
    return resourceClosePromise;
  }

  function forceClose(): void {
    server.closeAllConnections();
    // Include upgraded connections that closeAllConnections does not close.
    for (const socket of sockets) socket.destroy();
    try {
      options.forceCloseRedis();
    } catch (error) {
      logger.error({ err: error }, 'Forced Redis shutdown failed');
    }
  }

  function shutdown(reason: string, exitCode = 0): Promise<void> {
    if (exitCode !== 0) failed = true;
    if (shutdownPromise) return shutdownPromise;
    const wasStarting = state === 'starting';
    state = 'stopping';
    if (wasStarting) startupAbort.abort();
    logger.info({ reason }, 'Application shutdown started');
    const draining = Promise.all([closeHttp(), options.closeRealtime?.()]);

    shutdownPromise = (async () => {
      try {
        await withTimeout(async () => {
          await draining;
          // Requests retain database/cache access until HTTP has drained.
          await closeResources();
          if (state === 'stopped') return;
          logger.info({ exitCode: failed ? 1 : 0 }, 'Application shutdown completed');
          await new Promise<void>((resolve, reject) => {
            logger.flush((error) => error ? reject(error) : resolve());
          });
        }, options.shutdownTimeoutMs);
      } catch (error) {
        failed = true;
        logger.error({ err: error }, 'Graceful shutdown failed; forcing termination');
        // Start both cleanups even if HTTP draining exceeded the deadline.
        void closeResources();
        forceClose();
      } finally {
        state = 'stopped';
        options.exit(failed ? 1 : 0);
      }
    })();
    return shutdownPromise;
  }

  function listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        server.off('listening', onListening);
        server.off('error', onError);
        startupAbort.signal.removeEventListener('abort', onAbort);
      };
      const onListening = () => { cleanup(); resolve(); };
      const onError = (error: Error) => { cleanup(); reject(error); };
      const onAbort = () => { cleanup(); reject(new Error('Startup cancelled')); };
      server.once('listening', onListening);
      server.once('error', onError);
      startupAbort.signal.addEventListener('abort', onAbort, { once: true });
      try {
        server.listen({ port: options.port, signal: startupAbort.signal });
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  function start(): Promise<void> {
    if (startPromise) return startPromise;
    if (state !== 'idle') return Promise.resolve();
    state = 'starting';
    logger.info('Application startup started');
    startPromise = (async () => {
      try {
        await withTimeout(async () => {
          if (state !== 'starting') return;
          await Promise.all([
            Promise.resolve().then(options.checkDatabase).then(() => {
              if (state === 'starting') logger.info('PostgreSQL check passed');
            }),
            (async () => {
              await options.connectRedis();
              if (state !== 'starting') {
                options.forceCloseRedis();
                return;
              }
              const reply = await options.checkRedis();
              if (reply !== 'PONG') throw new Error('Unexpected Redis health reply');
              if (state === 'starting') logger.info('Redis check passed');
            })(),
          ]);
          if (state !== 'starting') return;
          await listen();
        }, options.startupTimeoutMs, startupAbort.signal);
        if (state !== 'starting') return;
        state = 'running';
        logger.info({ port: options.port }, 'HTTP server listening');
      } catch (error) {
        if (state !== 'starting') return;
        logger.fatal({ err: error }, 'Application startup failed');
        await shutdown('startup-failure', 1);
      }
    })();
    return startPromise;
  }

  return { start, shutdown, get state(): State { return state; } };
}

export type ApplicationLifecycle = ReturnType<typeof createLifecycle>;
