import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Knex } from 'knex';
import jwt from 'jsonwebtoken';
import { io, type Socket } from 'socket.io-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthService } from '../../src/modules/auth/auth.service';
import * as repository from '../../src/modules/auth/auth.repository';
import { createShipmentSockets } from '../../src/websocket/shipment-sockets';
import { createLifecycle } from '../../src/lifecycle/application';
import { captureLogs } from '../helpers/log-capture';

const secret = 'test-only-access-secret-32-characters-long';
const cleanups: (() => Promise<void>)[] = [];
type Reply = { ok: boolean; error?: { code: string; message: string }; data?: { shipmentId: string } };
const command = (socket: Socket, event: string, payload: unknown): Promise<Reply> =>
  socket.timeout(2000).emitWithAck(event, payload);

function waitFor<T>(socket: Socket, event: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.off(event, receive); reject(new Error(`Missing ${event}`)); }, 3000);
    function receive(value: T) { clearTimeout(timer); resolve(value); }
    socket.once(event, receive);
  });
}

async function fixture() {
  const users = new Map<string, repository.AuthUser>();
  const revoked = new Set<string>();
  const ownership = new Map<string, string>();
  vi.spyOn(repository, 'findUserById').mockImplementation(async (_db, id) => users.get(id));
  vi.spyOn(repository, 'hasActiveSession').mockImplementation(async (_db, id) => !revoked.has(id));
  const logs = captureLogs();
  const auth = new AuthService({} as Knex, secret);
  const hasShipment = vi.fn(async (organizationId: string | null, shipmentId: string) =>
    ownership.has(shipmentId) && (organizationId === null || ownership.get(shipmentId) === organizationId));
  const realtime = createShipmentSockets({ auth, hasShipment, logger: logs.logger });
  const server = createServer((_req, res) => res.end('ok'));
  realtime.attach(server);
  const closeDatabase = vi.fn(async () => {});
  const exit = vi.fn();
  const lifecycle = createLifecycle({ server, logger: logs.logger, port: 0,
    startupTimeoutMs: 2000, shutdownTimeoutMs: 2000,
    checkDatabase: async () => {}, connectRedis: async () => {}, checkRedis: async () => 'PONG',
    closeDatabase, closeRedis: async () => {}, forceCloseRedis: () => {}, closeRealtime: realtime.close, exit });
  cleanups.push(() => lifecycle.shutdown('test-cleanup'));
  await lifecycle.start();
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const organizationId = randomUUID();
  const shipmentId = randomUUID();
  ownership.set(shipmentId, organizationId);

  function token(role: repository.AuthUser['role'] = 'dispatcher', owner = organizationId, expiresIn = 900) {
    const id = randomUUID();
    users.set(id, { id, organization_id: owner, role, email: `${id}@example.com`,
      password_hash: 'unused-test-hash', first_name: 'Test', last_name: 'User' });
    return { id, accessToken: jwt.sign({ sub: id, organizationId: owner, role, sid: randomUUID(),
      token_use: 'access', jti: randomUUID() }, secret,
    { algorithm: 'HS256', issuer: 'mtms', audience: 'mtms-api', expiresIn }) };
  }

  function client(authData: unknown = { accessToken: token().accessToken }, transport = 'websocket', origin?: string) {
    const socket = io(url, { autoConnect: false, forceNew: true, reconnection: false,
      transports: [transport], auth: authData as Record<string, unknown>,
      ...(origin ? { extraHeaders: { Origin: origin } } : {}) });
    cleanups.push(async () => { socket.disconnect(); });
    return socket;
  }

  async function connect(socket: Socket) {
    const connected = waitFor(socket, 'connect');
    socket.connect();
    await connected;
    return socket;
  }

  return { ...realtime, server, lifecycle, closeDatabase, exit, logs, auth, users, revoked,
    ownership, hasShipment, organizationId, shipmentId, token, client, connect, url };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('shipment Socket.IO', () => {
  it.each(['websocket', 'polling'])('authenticates and subscribes all roles over %s', async (transport) => {
    const f = await fixture();
    for (const role of ['super_admin', 'admin', 'dispatcher', 'customer'] as const) {
      const socket = await f.connect(f.client({ accessToken: f.token(role).accessToken }, transport));
      expect(await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId.toUpperCase() }))
        .toEqual({ ok: true, data: { shipmentId: f.shipmentId } });
    }
  });

  it.each(['missing', 'malformed', 'expired', 'revoked', 'wrong-signature'])('rejects %s credentials safely', async (kind) => {
    const f = await fixture();
    const identity = f.token('dispatcher', f.organizationId, kind === 'expired' ? -1 : 900);
    if (kind === 'revoked') f.revoked.add(identity.id);
    const accessToken = kind === 'malformed' ? 'private-invalid-token'
      : kind === 'wrong-signature' ? `${identity.accessToken.slice(0, -12)}000000000000` : identity.accessToken;
    const socket = f.client(kind === 'missing' ? {} : { accessToken });
    const rejected = waitFor<Error & { data: { code: string } }>(socket, 'connect_error');
    socket.connect();
    expect((await rejected).data.code).toBe('UNAUTHENTICATED');
    expect(socket.connected).toBe(false);
    expect(f.logs.output()).not.toContain(accessToken);
  });

  it('hides missing and foreign shipments, including for administrators', async () => {
    const f = await fixture();
    const other = await f.connect(f.client({ accessToken: f.token('admin', randomUUID()).accessToken }));
    for (const shipmentId of [f.shipmentId, randomUUID()]) {
      expect(await command(other, 'shipment:subscribe', { shipmentId }))
        .toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'Resource not found' } });
    }
    for (const payload of [{ shipmentId: 'bad' }, { shipmentId: f.shipmentId, organizationId: f.organizationId },
      { room: `shipment:${f.shipmentId}` }, null]) {
      expect((await command(other, 'shipment:subscribe', payload)).error?.code).toBe('VALIDATION_ERROR');
    }
  });

  it('delivers only to authorized subscribers and stops after unsubscribe', async () => {
    const f = await fixture();
    const own = await f.connect(f.client());
    const idle = await f.connect(f.client());
    const other = await f.connect(f.client({ accessToken: f.token('admin', randomUUID()).accessToken }));
    const idleEvent = vi.fn(), otherEvent = vi.fn(), ownEvent = vi.fn();
    idle.on('shipment:updated', idleEvent);
    other.on('shipment:updated', otherEvent);
    own.on('shipment:updated', ownEvent);
    await command(own, 'shipment:subscribe', { shipmentId: f.shipmentId });
    await command(other, 'shipment:subscribe', { shipmentId: f.shipmentId });
    const delivered = waitFor<Record<string, string>>(own, 'shipment:updated');
    f.publish({ event: 'shipment:updated', organizationId: f.organizationId, shipmentId: f.shipmentId });
    expect(await delivered).toEqual({ shipmentId: f.shipmentId, occurredAt: expect.any(String) });
    await command(own, 'shipment:unsubscribe', { shipmentId: f.shipmentId });
    f.publish({ event: 'shipment:updated', organizationId: f.organizationId, shipmentId: f.shipmentId });
    // Acknowledged commands form a barrier after the queued delivery work.
    await command(own, 'shipment:unsubscribe', { shipmentId: f.shipmentId });
    expect(ownEvent).toHaveBeenCalledTimes(1);
    expect(idleEvent).not.toHaveBeenCalled();
    expect(otherEvent).not.toHaveBeenCalled();
  });

  it('emits consistent shipment and leg notifications in order', async () => {
    const f = await fixture();
    const socket = await f.connect(f.client());
    await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId });
    const received: string[] = [];
    socket.onAny((event: string) => received.push(event));
    const legId = randomUUID();
    for (const event of ['shipment:updated', 'shipment:status_changed'] as const) {
      f.publish({ event, organizationId: f.organizationId, shipmentId: f.shipmentId });
    }
    const delivered = waitFor<Record<string, string>>(socket, 'leg:status_changed');
    for (const event of ['leg:updated', 'leg:status_changed'] as const) {
      f.publish({ event, organizationId: f.organizationId, shipmentId: f.shipmentId, legId });
    }
    expect(await delivered).toEqual({ shipmentId: f.shipmentId, legId, occurredAt: expect.any(String) });
    expect(received).toEqual(['shipment:updated', 'shipment:status_changed', 'leg:updated', 'leg:status_changed']);
  });

  it('allows global administrators to subscribe across organizations and removes access after demotion', async () => {
    const f = await fixture();
    const identity = f.token('super_admin', randomUUID());
    const socket = await f.connect(f.client({ accessToken: identity.accessToken }));
    expect((await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId })).ok).toBe(true);
    const delivered = waitFor<Record<string, string>>(socket, 'shipment:updated');
    f.publish({ event: 'shipment:updated', organizationId: f.organizationId, shipmentId: f.shipmentId });
    expect((await delivered).shipmentId).toBe(f.shipmentId);
    expect((await command(socket, 'shipment:subscribe', { shipmentId: randomUUID() })).error?.code).toBe('NOT_FOUND');
    f.users.get(identity.id)!.role = 'admin';
    const received = vi.fn();
    socket.on('shipment:updated', received);
    f.publish({ event: 'shipment:updated', organizationId: f.organizationId, shipmentId: f.shipmentId });
    await command(socket, 'shipment:unsubscribe', { shipmentId: f.shipmentId });
    expect(received).not.toHaveBeenCalled();
    expect((await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId })).error?.code).toBe('NOT_FOUND');
  });

  it.each(['subscribe', 'delivery'])('rejects a revoked session before %s', async (operation) => {
    const f = await fixture();
    const identity = f.token();
    const socket = await f.connect(f.client({ accessToken: identity.accessToken }));
    await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId });
    const received = vi.fn();
    socket.on('shipment:updated', received);
    f.revoked.add(identity.id);
    const disconnected = waitFor(socket, 'disconnect');
    if (operation === 'subscribe') {
      expect((await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId })).error?.code)
        .toBe('UNAUTHENTICATED');
    } else {
      f.publish({ event: 'shipment:updated', organizationId: f.organizationId, shipmentId: f.shipmentId });
    }
    await disconnected;
    expect(received).not.toHaveBeenCalled();
    expect(f.logs.output()).not.toContain(identity.accessToken);
  });

  it.each(['organization', 'ownership', 'database'])('fails closed after a change to %s', async (change) => {
    const f = await fixture();
    const identity = f.token();
    const socket = await f.connect(f.client({ accessToken: identity.accessToken }));
    await command(socket, 'shipment:subscribe', { shipmentId: f.shipmentId });
    const received = vi.fn();
    socket.on('shipment:updated', received);
    const disconnected = change === 'ownership' ? undefined : waitFor(socket, 'disconnect');
    if (change === 'organization') f.users.get(identity.id)!.organization_id = randomUUID();
    if (change === 'ownership') f.ownership.set(f.shipmentId, randomUUID());
    if (change === 'database') f.hasShipment.mockRejectedValue(new Error('private database detail'));
    f.publish({ event: 'shipment:updated', organizationId: f.organizationId, shipmentId: f.shipmentId });
    if (disconnected) await disconnected;
    else await command(socket, 'shipment:unsubscribe', { shipmentId: f.shipmentId });
    expect(received).not.toHaveBeenCalled();
    expect(f.logs.output()).not.toContain('private database detail');
  });

  it('disconnects when the access token expires', async () => {
    const f = await fixture();
    const socket = await f.connect(f.client({ accessToken: f.token('customer', f.organizationId, 2).accessToken }));
    await waitFor(socket, 'disconnect');
    expect(socket.connected).toBe(false);
  });

  it.each(['websocket', 'polling'])('rejects cross-host browser origins over %s', async (transport) => {
    const f = await fixture();
    const socket = f.client({ accessToken: f.token().accessToken }, transport, 'https://foreign.example');
    const rejected = waitFor(socket, 'connect_error');
    socket.connect();
    await rejected;
    expect(socket.connected).toBe(false);
  });

  it('closes connected sockets before dependencies without hitting the shutdown deadline', async () => {
    const f = await fixture();
    const socket = await f.connect(f.client());
    const disconnected = waitFor(socket, 'disconnect');
    await f.lifecycle.shutdown('SIGTERM');
    await disconnected;
    expect(f.closeDatabase).toHaveBeenCalledTimes(1);
    expect(f.exit).toHaveBeenCalledExactlyOnceWith(0);
    expect(f.server.listening).toBe(false);
  });
});
