import type { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import type { Logger } from 'pino';
import { Server, type Socket } from 'socket.io';
import { z } from 'zod';
import { AppError, errorDefinitions } from '../errors/app-error';
import type { AuthService } from '../modules/auth/auth.service';
import type { PublishShipmentUpdate, ShipmentUpdate } from '../modules/shipments/shipment-updates';
import { organizationScope, type OrganizationScope } from '../modules/auth/organization-access';

const subscription = z.object({ shipmentId: z.uuid().transform((id) => id.toLowerCase()) }).strict();
const credentials = z.object({ accessToken: z.string().min(1).max(4096) }).strict();
const room = (id: string) => `shipment:${id}`;

function publicError(error: unknown) {
  const code = error instanceof AppError ? error.code
    : error instanceof z.ZodError ? 'VALIDATION_ERROR' : 'INTERNAL_SERVER_ERROR';
  return { code, message: errorDefinitions[code].message };
}

type Acknowledge = (result:
  | { ok: true; data: { shipmentId: string } }
  | { ok: false; error: ReturnType<typeof publicError> }
) => void;

interface Session {
  accessToken: string;
  organizationId: string;
  expiresAt: number;
  tail: Promise<void>;
  pending: number;
}

export function createShipmentSockets(options: {
  auth: Pick<AuthService, 'authenticate'>;
  hasShipment: (organizationId: OrganizationScope, shipmentId: string) => Promise<boolean>;
  logger: Logger;
}) {
  let closing = false;
  const sessions = new WeakMap<Socket, Session>();
  const io = new Server({
    serveClient: false,
    maxHttpBufferSize: 16 * 1024,
    // Recovery must not restore rooms without fresh authentication and authorization.
    allowRequest: (request, done) => {
      let allowed = request.headers['sec-fetch-site'] !== 'cross-site';
      if (request.headers.origin) {
        try {
          const origin = new URL(request.headers.origin);
          allowed &&= ['http:', 'https:'].includes(origin.protocol) && origin.host === request.headers.host;
        } catch { allowed = false; }
      }
      done(null, allowed && !closing);
    },
  });

  async function authenticate(socket: Socket) {
    const session = sessions.get(socket);
    if (closing || !session || session.expiresAt <= Date.now()) throw new AppError('UNAUTHENTICATED');
    const user = await options.auth.authenticate(session.accessToken);
    if (user.organizationId !== session.organizationId) throw new AppError('UNAUTHENTICATED');
    return user;
  }

  // Serialize room changes and deliveries for each connection, with a bounded backlog.
  function enqueue(socket: Socket, operation: () => Promise<void>) {
    const session = sessions.get(socket);
    if (!session || closing || !socket.connected) return;
    if (session.pending >= 100) { socket.disconnect(true); return; }
    session.pending++;
    session.tail = session.tail.then(async () => {
      if (socket.connected && !closing) await operation();
    }).catch((error: unknown) => {
      options.logger.error({ err: error }, 'Shipment socket operation failed');
      socket.disconnect(true);
    }).finally(() => { session.pending--; });
  }

  io.use((socket, next) => {
    void (async () => {
      if (closing) throw new AppError('SERVICE_UNAVAILABLE');
      const { accessToken } = credentials.parse(socket.handshake.auth);
      const user = await options.auth.authenticate(accessToken);
      // Signature and required claims have already been verified by AuthService.
      const { exp } = z.object({ exp: z.number() }).parse(jwt.decode(accessToken));
      if (exp * 1000 <= Date.now() || closing) throw new AppError('UNAUTHENTICATED');
      sessions.set(socket, { accessToken, organizationId: user.organizationId,
        expiresAt: exp * 1000, tail: Promise.resolve(), pending: 0 });
      next();
    })().catch((error: unknown) => {
      const failure = publicError(error instanceof z.ZodError ? new AppError('UNAUTHENTICATED') : error);
      next(Object.assign(new Error(failure.message), { data: failure }));
    });
  });

  io.on('connection', (socket) => {
    const session = sessions.get(socket)!;
    const expiry = setTimeout(() => socket.disconnect(true), Math.max(0, session.expiresAt - Date.now()));
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));

    function changeSubscription(action: 'subscribe' | 'unsubscribe', payload: unknown, ack: unknown) {
      if (typeof ack !== 'function') return;
      const reply = ack as Acknowledge;
      enqueue(socket, async () => {
        try {
          const user = await authenticate(socket);
          const { shipmentId } = subscription.parse(payload);
          if (action === 'subscribe') {
            if (!await options.hasShipment(organizationScope(user), shipmentId)) throw new AppError('NOT_FOUND');
            if (socket.rooms.size >= 101 && !socket.rooms.has(room(shipmentId))) {
              throw new AppError('TOO_MANY_REQUESTS');
            }
            if (!socket.connected || closing) return;
            await socket.join(room(shipmentId));
          } else {
            await socket.leave(room(shipmentId));
          }
          reply({ ok: true, data: { shipmentId } });
        } catch (error) {
          reply({ ok: false, error: publicError(error) });
          if (error instanceof AppError ? error.code === 'UNAUTHENTICATED' : !(error instanceof z.ZodError)) {
            socket.disconnect(true);
          }
        }
      });
    }

    socket.on('shipment:subscribe', (payload: unknown, ack: unknown) => changeSubscription('subscribe', payload, ack));
    socket.on('shipment:unsubscribe', (payload: unknown, ack: unknown) => changeSubscription('unsubscribe', payload, ack));
  });

  const publish: PublishShipmentUpdate = (update: ShipmentUpdate) => {
    if (closing) return;
    const recipients = io.sockets.adapter.rooms.get(room(update.shipmentId));
    if (!recipients) return;
    const payload = { shipmentId: update.shipmentId,
      ...('legId' in update ? { legId: update.legId } : {}), occurredAt: new Date().toISOString() };
    for (const id of recipients) {
      const socket = io.sockets.sockets.get(id);
      if (!socket) continue;
      enqueue(socket, async () => {
        if (!socket.rooms.has(room(update.shipmentId))) return;
        const user = await authenticate(socket);
        if ((user.role !== 'super_admin' && user.organizationId !== update.organizationId)
          || !await options.hasShipment(organizationScope(user), update.shipmentId)) {
          await socket.leave(room(update.shipmentId));
          return;
        }
        if (socket.connected && !closing && sessions.get(socket)!.expiresAt > Date.now()) {
          socket.emit(update.event, payload);
        }
      });
    }
  };

  return {
    attach: (server: HttpServer) => { io.attach(server); },
    publish,
    close: () => {
      closing = true;
      const pending = [...io.sockets.sockets.values()].map((socket) => sessions.get(socket)?.tail);
      const closed = new Promise<void>((resolve, reject) => io.close((error?: NodeJS.ErrnoException) => {
        if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      }));
      return Promise.all([closed, ...pending]).then(() => {});
    },
  };
}
