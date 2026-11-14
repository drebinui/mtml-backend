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

let removeProcessHandlers = () => {};
let lifecycle: ApplicationLifecycle | undefined;
const checkReadiness = createReadinessCheck({
  isRunning: () => lifecycle?.state === 'running',
  checkDatabase: () => db.raw('SELECT 1'),
  checkRedis: () => redis.ping(),
  timeoutMs: env.READINESS_TIMEOUT_MS,
  logger,
});
lifecycle = createLifecycle({
  server: createServer(createApp(logger, checkReadiness, {
    service: new AuthService(db, env.JWT_ACCESS_SECRET), secureCookie: env.APP_ENV !== 'local',
  }, {
    shipments: new ShipmentsService(db),
    locations: new LocationsService(db),
    carriers: new CarriersService(db),
    shipmentLegs: new ShipmentLegsService(db),
  })),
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
  exit: (code) => {
    removeProcessHandlers();
    process.exit(code);
  },
});

// Register before dependency checks so startup can also be interrupted safely.
removeProcessHandlers = registerProcessHandlers(lifecycle, logger);
void lifecycle.start();
