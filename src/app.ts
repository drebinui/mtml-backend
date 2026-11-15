import express from 'express';
import type { Logger } from 'pino';
import { createLogger } from './logging/logger';
import { requestLogging } from './middleware/request-logging';
import { errorHandler } from './middleware/error-handler';
import { notFound } from './middleware/not-found';
import { diagnosticsRoutes } from './modules/diagnostics/diagnostics.routes';
import { authRoutes } from './modules/auth/auth.routes';
import type { AuthService } from './modules/auth/auth.service';
import { shipmentsRoutes } from './modules/shipments/shipments.routes';
import type { ShipmentsService } from './modules/shipments/shipments.service';
import { locationsRoutes } from './modules/locations/locations.routes';
import type { LocationsService } from './modules/locations/locations.service';
import { carriersRoutes } from './modules/carriers/carriers.routes';
import type { CarriersService } from './modules/carriers/carriers.service';
import { legRoutes, shipmentLegsRoutes } from './modules/shipment-legs/shipment-legs.routes';
import type { ShipmentLegsService } from './modules/shipment-legs/shipment-legs.service';
import { usersRoutes } from './modules/users/users.routes';
import type { UsersService } from './modules/users/users.service';

export function createApp(
  logger: Logger = createLogger(),
  checkReadiness: () => Promise<boolean> = async () => false,
  auth?: { service: AuthService; secureCookie: boolean },
  resources: {
    shipments?: ShipmentsService; locations?: LocationsService;
    carriers?: CarriersService; shipmentLegs?: ShipmentLegsService; users?: UsersService;
  } = {},
  trustedProxyIps: string[] = [],
) {
  const app = express();
  app.set('trust proxy', trustedProxyIps.length ? trustedProxyIps : false);

  app.use(requestLogging(logger));
  app.use(express.json());

  app.use(diagnosticsRoutes(checkReadiness));
  if (auth) app.use('/api/v1', authRoutes(auth.service, auth.secureCookie));
  if (auth && resources.users) app.use('/api/v1/users', usersRoutes(auth.service, resources.users));
  if (auth && resources.shipmentLegs) {
    app.use('/api/v1/shipments/:shipmentId/legs', shipmentLegsRoutes(auth.service, resources.shipmentLegs));
    app.use('/api/v1/legs', legRoutes(auth.service, resources.shipmentLegs));
  }
  if (auth && resources.shipments) {
    app.use('/api/v1/shipments', shipmentsRoutes(auth.service, resources.shipments));
  }
  if (auth && resources.locations) {
    app.use('/api/v1/locations', locationsRoutes(auth.service, resources.locations));
  }
  if (auth && resources.carriers) {
    app.use('/api/v1/carriers', carriersRoutes(auth.service, resources.carriers));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

export const app = createApp();
