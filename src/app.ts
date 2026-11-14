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

export function createApp(
  logger: Logger = createLogger(),
  checkReadiness: () => Promise<boolean> = async () => false,
  auth?: { service: AuthService; secureCookie: boolean },
  resources: { shipments?: ShipmentsService; locations?: LocationsService } = {},
) {
  const app = express();

  app.use(requestLogging(logger));
  app.use(express.json());

  app.use(diagnosticsRoutes(checkReadiness));
  if (auth) app.use('/api/v1', authRoutes(auth.service, auth.secureCookie));
  if (auth && resources.shipments) {
    app.use('/api/v1/shipments', shipmentsRoutes(auth.service, resources.shipments));
  }
  if (auth && resources.locations) {
    app.use('/api/v1/locations', locationsRoutes(auth.service, resources.locations));
  }

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

export const app = createApp();
