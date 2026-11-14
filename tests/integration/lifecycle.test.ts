import { once } from 'node:events';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLifecycle } from '../../src/lifecycle/application';
import { captureLogs } from '../helpers/log-capture';

const cleanups: (() => Promise<void>)[] = [];

function fixture(server: Server, shutdownTimeoutMs = 1000, port = 0) {
  const closeDatabase = vi.fn(async () => {});
  const closeRedis = vi.fn(async () => {});
  const exit = vi.fn();
  const lifecycle = createLifecycle({
    server, logger: captureLogs().logger, port, startupTimeoutMs: 2000, shutdownTimeoutMs,
    checkDatabase: async () => {}, connectRedis: async () => {}, checkRedis: async () => 'PONG',
    closeDatabase, closeRedis, forceCloseRedis: vi.fn(), exit,
  });
  cleanups.push(() => lifecycle.shutdown('test-cleanup'));
  return { lifecycle, closeDatabase, closeRedis, exit };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function makeRequest(server: Server) {
  return new Promise<string>((resolve, reject) => {
    const req = get({ hostname: '127.0.0.1', port: (server.address() as AddressInfo).port, agent: false }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += String(chunk); });
      res.on('end', () => resolve(body));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

describe('HTTP lifecycle', () => {
  it('starts once, drains an active request, then closes both dependencies', async () => {
    let finish!: () => void;
    let entered!: () => void;
    const requestEntered = new Promise<void>((resolve) => { entered = resolve; });
    const server = createServer((_req, res) => {
      finish = () => res.end('completed');
      entered();
    });
    const f = fixture(server);
    const first = f.lifecycle.start();
    expect(f.lifecycle.start()).toBe(first);
    await first;
    expect(f.lifecycle.state).toBe('running');
    const response = makeRequest(server);
    await requestEntered;
    const stopping = f.lifecycle.shutdown('SIGTERM');
    expect(server.listening).toBe(false);
    expect(f.closeDatabase).not.toHaveBeenCalled();
    expect(f.closeRedis).not.toHaveBeenCalled();
    finish();
    expect(await response).toBe('completed');
    await stopping;
    expect(f.closeDatabase).toHaveBeenCalledTimes(1);
    expect(f.closeRedis).toHaveBeenCalledTimes(1);
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('forces a stuck HTTP request to close at the shutdown deadline', async () => {
    let entered!: () => void;
    const requestEntered = new Promise<void>((resolve) => { entered = resolve; });
    const server = createServer(() => { entered(); });
    const f = fixture(server, 100);
    await f.lifecycle.start();
    // Attach a rejection handler immediately so intentional socket destruction is handled.
    const response = makeRequest(server).then(() => false, () => true);
    await requestEntered;
    await f.lifecycle.shutdown('SIGTERM');
    expect(await response).toBe(true);
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(f.closeDatabase).toHaveBeenCalledTimes(1);
    expect(f.closeRedis).toHaveBeenCalledTimes(1);
  });

  it('cleans up dependencies if the HTTP port is already occupied', async () => {
    const occupied = createServer();
    occupied.listen(0);
    await once(occupied, 'listening');
    cleanups.push(() => new Promise<void>((resolve) => occupied.close(() => resolve())));
    const f = fixture(createServer(), 1000, (occupied.address() as AddressInfo).port);
    await f.lifecycle.start();
    expect(f.lifecycle.state).toBe('stopped');
    expect(f.closeDatabase).toHaveBeenCalledTimes(1);
    expect(f.closeRedis).toHaveBeenCalledTimes(1);
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('handles a runtime HTTP server failure through shutdown', async () => {
    const server = createServer();
    const f = fixture(server);
    await f.lifecycle.start();
    server.emit('error', new Error('HTTP failure'));
    await f.lifecycle.shutdown('test-wait');
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(server.listening).toBe(false);
  });
});
