import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from '../../errors/app-error';
import { type AuthService, accessTokenLifetimeSeconds, refreshTokenLifetimeMs } from './auth.service';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
}).strict();

export function authRoutes(service: AuthService, secureCookie: boolean) {
  const router = Router();
  const loginLimiter = rateLimit({
    windowMs: 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError('TOO_MANY_REQUESTS')),
  });

  async function login(req: Request, res: Response): Promise<void> {
    // Reject browser form submissions and cross-site requests before checking credentials.
    if (!req.is('application/json')) throw new AppError('UNSUPPORTED_MEDIA_TYPE');
    if (req.get('Sec-Fetch-Site') === 'cross-site') throw new AppError('FORBIDDEN');

    const { email, password } = loginSchema.parse(req.body);
    const { accessToken, refreshToken, user } = await service.login(email, password);

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'strict',
      path: '/api/v1/auth',
      maxAge: refreshTokenLifetimeMs,
    });
    res.json({ data: { accessToken, tokenType: 'Bearer', expiresIn: accessTokenLifetimeSeconds, user } });
  }

  router.post('/login', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, loginLimiter, login);
  return router;
}
