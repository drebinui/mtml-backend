import express from 'express';
import type { Logger } from 'pino';
import { createLogger } from './logging/logger';
import { requestLogging } from './middleware/request-logging';
import { errorHandler } from './middleware/error-handler';
import { notFound } from './middleware/not-found';
import { diagnosticsRoutes } from './modules/diagnostics/diagnostics.routes';
import { authRoutes } from './modules/auth/auth.routes';
import type { AuthService } from './modules/auth/auth.service';

export function createApp(
  logger: Logger = createLogger(),
  checkReadiness: () => Promise<boolean> = async () => false,
  auth?: { service: AuthService; secureCookie: boolean },
) {
  const app = express();

  app.use(requestLogging(logger));
  app.use(express.json());

  app.use(diagnosticsRoutes(checkReadiness));
  if (auth) app.use('/api/v1/auth', authRoutes(auth.service, auth.secureCookie));

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

export const app = createApp();
