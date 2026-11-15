import { createServer } from 'node:http';
import { createApp } from './app';
import { env } from './config/env';
import { db } from './database/knex';
import { redis, connectRedis, closeRedis, forceCloseRedis } from './cache/redis';
import { logger } from './logging';
import { createLifecycle, type ApplicationLifecycle } from './lifecycle/application';
import { registerProcessHandlers } from './lifecycle/process-handlers';
import { createReadinessCheck } from './modules/diagnostics/readiness.service';
import { AuthService } from './modules/auth/auth.service';
import { ShipmentsService } from './modules/shipments/shipments.service';
import { LocationsService } from './modules/locations/locations.service';
import { CarriersService } from './modules/carriers/carriers.service';
import { ShipmentLegsService } from './modules/shipment-legs/shipment-legs.service';
import { findShipment } from './modules/shipments/shipments.repository';
import { createShipmentSockets } from './websocket/shipment-sockets';
import { ReferenceCache } from './cache/reference-cache';
import { createRedisReferenceStore } from './cache/redis-reference-store';
import { UsersService } from './modules/users/users.service';

let removeProcessHandlers = () => {};
let lifecycle: ApplicationLifecycle | undefined;
const checkReadiness = createReadinessCheck({
  isRunning: () => lifecycle?.state === 'running',
  checkDatabase: () => db.raw('SELECT 1'),
  checkRedis: () => redis.ping(),
  timeoutMs: env.READINESS_TIMEOUT_MS,
  logger,
});
const auth = new AuthService(db, env.JWT_ACCESS_SECRET);
const referenceCache = new ReferenceCache(createRedisReferenceStore(redis), {
  namespace: `mtms:${env.APP_ENV}:reference:v1`,
  ttlSeconds: env.REFERENCE_CACHE_TTL_SECONDS,
  timeoutMs: env.CACHE_COMMAND_TIMEOUT_MS,
}, logger);
const realtime = createShipmentSockets({
  auth, logger,
  hasShipment: async (organizationId, shipmentId) => Boolean(await findShipment(db, organizationId, shipmentId)),
});
const server = createServer(createApp(logger, checkReadiness, {
    service: auth, secureCookie: env.APP_ENV !== 'local',
  }, {
    shipments: new ShipmentsService(db, realtime.publish),
    users: new UsersService(db),
    locations: new LocationsService(db, referenceCache),
    carriers: new CarriersService(db, referenceCache),
    shipmentLegs: new ShipmentLegsService(db, realtime.publish),
  }, env.TRUST_PROXY_IPS));
realtime.attach(server);
lifecycle = createLifecycle({
  server,
  logger,
  port: env.PORT,
  startupTimeoutMs: env.STARTUP_TIMEOUT_MS,
  shutdownTimeoutMs: env.SHUTDOWN_TIMEOUT_MS,
  checkDatabase: () => db.raw('SELECT 1'),
  connectRedis,
  checkRedis: () => redis.ping(),
  closeDatabase: () => db.destroy(),
  closeRedis,
  forceCloseRedis,
  closeRealtime: realtime.close,
  exit: (code) => {
    removeProcessHandlers();
    process.exit(code);
  },
});

// Register before dependency checks so startup can also be interrupted safely.
removeProcessHandlers = registerProcessHandlers(lifecycle, logger);
void lifecycle.start();
