import { Router } from 'express';
import { AppError } from '../../errors/app-error';

export function diagnosticsRoutes(checkReadiness: () => Promise<boolean>) {
  const router = Router();

  router.get('/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({
      status: 'ok', service: 'mtms-backend', timestamp: new Date().toISOString(),
    });
  });

  router.get('/ready', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!await checkReadiness()) throw new AppError('SERVICE_UNAVAILABLE');
    res.status(200).json({
      status: 'ready', service: 'mtms-backend', timestamp: new Date().toISOString(),
    });
  });

  return router;
}
