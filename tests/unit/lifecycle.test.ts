import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLifecycle, type ApplicationLifecycle } from '../../src/lifecycle/application';
import { registerProcessHandlers } from '../../src/lifecycle/process-handlers';
import { captureLogs } from '../helpers/log-capture';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

const fixtures: ApplicationLifecycle[] = [];
function fixture(timeouts: { startupTimeoutMs?: number; shutdownTimeoutMs?: number } = {}) {
  const server = createServer();
  const logs = captureLogs();
  const dependencies = {
    checkDatabase: vi.fn(async () => {}),
    connectRedis: vi.fn(async () => {}),
    checkRedis: vi.fn(async () => 'PONG'),
    closeDatabase: vi.fn(async () => {}),
    closeRedis: vi.fn(async () => {}),
    forceCloseRedis: vi.fn(),
    exit: vi.fn(),
  };
  const lifecycle = createLifecycle({
    server, logger: logs.logger, port: 0, startupTimeoutMs: 1000, shutdownTimeoutMs: 300,
    ...dependencies, ...timeouts,
  });
  fixtures.push(lifecycle);
  return { server, lifecycle, logs, ...dependencies };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const lifecycle of fixtures.splice(0)) {
    if (lifecycle.state !== 'stopped') await lifecycle.shutdown('test-cleanup');
  }
});

describe('application lifecycle', () => {
  it.each(['postgres', 'redis-connect', 'redis-ping'])(
    'does not open HTTP when %s fails and cleans up both dependencies', async (dependency) => {
      const f = fixture();
      const error = new Error('dependency-secret');
      if (dependency === 'postgres') f.checkDatabase.mockRejectedValue(error);
      if (dependency === 'redis-connect') f.connectRedis.mockRejectedValue(error);
      if (dependency === 'redis-ping') f.checkRedis.mockRejectedValue(error);
      await f.lifecycle.start();
      expect(f.server.listening).toBe(false);
      expect(f.closeDatabase).toHaveBeenCalledTimes(1);
      expect(f.closeRedis).toHaveBeenCalledTimes(1);
      expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
      expect(f.logs.output()).not.toContain('dependency-secret');
    },
  );

  it('requires a successful Redis PING response', async () => {
    const f = fixture();
    f.checkRedis.mockResolvedValue('unexpected');
    await f.lifecycle.start();
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(f.server.listening).toBe(false);
  });

  it('cancels startup when signalled during a pending database check', async () => {
    const f = fixture();
    const entered = deferred();
    const gate = deferred();
    f.checkDatabase.mockImplementation(async () => { entered.resolve(); await gate.promise; });
    const starting = f.lifecycle.start();
    await entered.promise;
    const events = new EventEmitter();
    const dispose = registerProcessHandlers(f.lifecycle, f.logs.logger, events);
    events.emit('SIGTERM');
    events.emit('SIGINT');
    await f.lifecycle.shutdown('test-wait');
    gate.resolve();
    await starting;
    dispose();
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(f.closeDatabase).toHaveBeenCalledTimes(1);
    expect(f.closeRedis).toHaveBeenCalledTimes(1);
    expect(f.server.listening).toBe(false);
    expect(events.listenerCount('SIGTERM')).toBe(0);
  });

  it('does not start dependency work after immediate cancellation', async () => {
    const f = fixture();
    const starting = f.lifecycle.start();
    await f.lifecycle.shutdown('SIGINT');
    await starting;
    expect(f.checkDatabase).not.toHaveBeenCalled();
    expect(f.connectRedis).not.toHaveBeenCalled();
    expect(f.server.listening).toBe(false);
  });

  it('force-closes a Redis connection that finishes after cancellation', async () => {
    const f = fixture();
    const entered = deferred();
    const gate = deferred();
    f.connectRedis.mockImplementation(async () => { entered.resolve(); await gate.promise; });
    const starting = f.lifecycle.start();
    await entered.promise;
    await f.lifecycle.shutdown('SIGTERM');
    gate.resolve();
    await starting;
    await Promise.resolve();
    expect(f.forceCloseRedis).toHaveBeenCalledTimes(1);
    expect(f.checkRedis).not.toHaveBeenCalled();
    expect(f.server.listening).toBe(false);
  });

  it('bounds startup and prevents late checks from opening HTTP', async () => {
    vi.useFakeTimers();
    const f = fixture({ startupTimeoutMs: 50 });
    const gate = deferred();
    f.checkDatabase.mockImplementation(() => gate.promise);
    const starting = f.lifecycle.start();
    await vi.advanceTimersByTimeAsync(51);
    await starting;
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
    gate.resolve();
    await Promise.resolve();
    expect(f.server.listening).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds cleanup and force-closes connections when a dependency hangs', async () => {
    vi.useFakeTimers();
    const f = fixture({ shutdownTimeoutMs: 50 });
    f.closeDatabase.mockImplementation(() => new Promise(() => {}));
    const stopping = f.lifecycle.shutdown('SIGTERM');
    await vi.advanceTimersByTimeAsync(51);
    await stopping;
    expect(f.closeRedis).toHaveBeenCalledTimes(1);
    expect(f.forceCloseRedis).toHaveBeenCalledTimes(1);
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('attempts database cleanup even if Redis cleanup fails', async () => {
    const f = fixture();
    f.closeRedis.mockRejectedValue(new Error('close-secret'));
    await f.lifecycle.shutdown('SIGTERM');
    expect(f.closeDatabase).toHaveBeenCalledTimes(1);
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(f.logs.output()).not.toContain('close-secret');
  });

  it.each(['uncaughtException', 'unhandledRejection'])(
    'upgrades the exit code when %s occurs during shutdown', async (event) => {
      const f = fixture();
      const gate = deferred();
      f.closeDatabase.mockImplementation(() => gate.promise);
      const events = new EventEmitter();
      const dispose = registerProcessHandlers(f.lifecycle, f.logs.logger, events);
      const first = f.lifecycle.shutdown('SIGTERM');
      expect(f.lifecycle.shutdown('SIGINT')).toBe(first);
      events.emit(event, new Error('fatal-secret'));
      gate.resolve();
      await first;
      dispose();
      expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
      expect(f.logs.output()).not.toContain('fatal-secret');
    },
  );
});
