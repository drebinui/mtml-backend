import { afterEach, describe, expect, it, vi } from 'vitest';
import { createReadinessCheck } from '../../src/modules/diagnostics/readiness.service';
import { captureLogs } from '../helpers/log-capture';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture() {
  const logs = captureLogs();
  const options = {
    isRunning: vi.fn(() => true),
    checkDatabase: vi.fn(async () => {}),
    checkRedis: vi.fn(async () => 'PONG'),
    timeoutMs: 50,
    logger: logs.logger,
  };
  return { ...options, logs, ready: createReadinessCheck(options) };
}

afterEach(() => { vi.useRealTimers(); });

describe('readiness probes', () => {
  it('does not query dependencies before startup or during shutdown', async () => {
    const f = fixture();
    f.isRunning.mockReturnValue(false);
    expect(await f.ready()).toBe(false);
    expect(f.checkDatabase).not.toHaveBeenCalled();
    expect(f.checkRedis).not.toHaveBeenCalled();
  });

  it('shares a probe between overlapping callers', async () => {
    const f = fixture();
    const gate = deferred();
    f.checkDatabase.mockImplementation(() => gate.promise);
    const first = f.ready();
    const second = f.ready();
    expect(f.checkDatabase).toHaveBeenCalledTimes(1);
    expect(f.checkRedis).toHaveBeenCalledTimes(1);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([true, true]);
  });

  it('rechecks lifecycle state after successful dependency checks', async () => {
    const f = fixture();
    const gate = deferred();
    f.checkDatabase.mockImplementation(() => gate.promise);
    const pending = f.ready();
    f.isRunning.mockReturnValue(false);
    gate.resolve();
    expect(await pending).toBe(false);
  });

  it.each(['postgres', 'redis'])(
    'reports a %s failure safely and recovers on a later probe', async (dependency) => {
      const f = fixture();
      const failure = new Error('connection-password=probe-secret');
      if (dependency === 'postgres') f.checkDatabase.mockRejectedValueOnce(failure);
      else f.checkRedis.mockRejectedValueOnce(failure);
      expect(await f.ready()).toBe(false);
      await expect.poll(f.ready).toBe(true);
      expect(f.logs.output()).not.toContain('probe-secret');
    },
  );

  it('rejects an unexpected Redis PING reply', async () => {
    const f = fixture();
    f.checkRedis.mockResolvedValue('unexpected');
    expect(await f.ready()).toBe(false);
  });

  it('bounds probe time and does not accumulate checks while a probe remains stuck', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const gate = deferred();
    f.checkDatabase.mockImplementationOnce(() => gate.promise);
    const pending = f.ready();
    await vi.advanceTimersByTimeAsync(51);
    expect(await pending).toBe(false);
    expect(await f.ready()).toBe(false);
    expect(await f.ready()).toBe(false);
    expect(f.checkDatabase).toHaveBeenCalledTimes(1);
    expect(f.checkRedis).toHaveBeenCalledTimes(1);
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(await f.ready()).toBe(true);
    expect(f.checkDatabase).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
