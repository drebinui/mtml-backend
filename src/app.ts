import express from 'express';
import type { Logger } from 'pino';
import { createLogger } from './logging/logger';
import { requestLogging } from './middleware/request-logging';
import { errorHandler } from './middleware/error-handler';
import { notFound } from './middleware/not-found';
import { diagnosticsRoutes } from './modules/diagnostics/diagnostics.routes';

export function createApp(
  logger: Logger = createLogger(),
  checkReadiness: () => Promise<boolean> = async () => false,
) {
  const app = express();

  app.use(requestLogging(logger));
  app.use(express.json());

  app.use(diagnosticsRoutes(checkReadiness));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

export const app = createApp();
