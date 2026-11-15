import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { AppError } from '../../errors/app-error';
import { authenticate } from '../../middleware/authenticate';
import { type AuthService, accessTokenLifetimeSeconds, refreshTokenLifetimeMs } from './auth.service';
import { signupSchema } from './signup.schema';

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(128),
}).strict();

export function authRoutes(service: AuthService, secureCookie: boolean) {
  const router = Router();
  const cookieOptions = {
    httpOnly: true, secure: secureCookie, sameSite: 'strict' as const, path: '/api/v1/auth',
  };
  const loginLimiter = rateLimit({
    windowMs: 60_000, limit: 10, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError('TOO_MANY_REQUESTS')),
  });
  const signupLimiter = rateLimit({
    windowMs: 60_000, limit: 5, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, _res, next) => next(new AppError('TOO_MANY_REQUESTS')),
  });

  function sendTokens(res: Response, result: Awaited<ReturnType<AuthService['login']>> & {
    organization?: Awaited<ReturnType<AuthService['signup']>>['organization'];
  }) {
    const { accessToken, refreshToken, user } = result;
    res.cookie('refresh_token', refreshToken, { ...cookieOptions, maxAge: refreshTokenLifetimeMs });
    res.json({ data: { accessToken, tokenType: 'Bearer', expiresIn: accessTokenLifetimeSeconds, user,
      ...(result.organization ? { organization: result.organization } : {}) } });
  }

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.use(['/auth/signup', '/auth/login', '/auth/refresh', '/auth/logout'], (req, _res, next) => {
    if (req.method === 'POST') {
      if (!req.is('application/json')) throw new AppError('UNSUPPORTED_MEDIA_TYPE');
      if (req.get('Sec-Fetch-Site') === 'cross-site') throw new AppError('FORBIDDEN');
    }
    next();
  });
  router.post('/auth/signup', signupLimiter, async (req, res) => {
    const result = await service.signup(signupSchema.parse(req.body));
    res.status(201);
    sendTokens(res, result);
  });
  router.post('/auth/login', loginLimiter, async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    sendTokens(res, await service.login(email, password));
  });
  router.post('/auth/refresh', async (req, res) => {
    try {
      sendTokens(res, await service.refresh(readRefreshCookie(req)));
    } catch (error) {
      if (error instanceof AppError && error.code === 'UNAUTHENTICATED') {
        res.clearCookie('refresh_token', cookieOptions);
      }
      throw error;
    }
  });
  router.post('/auth/logout', async (req, res) => {
    await service.logout(readRefreshCookie(req));
    res.clearCookie('refresh_token', cookieOptions).sendStatus(204);
  });
  router.get('/users/me', authenticate(service), (_req, res) => {
    res.json({ data: { user: res.locals.user } });
  });
  return router;
}

function readRefreshCookie(req: Request): string {
  const cookies = (req.get('Cookie') ?? '').split(';')
    .map((cookie) => cookie.trim()).filter((cookie) => cookie.startsWith('refresh_token='));
  if (cookies.length !== 1) throw new AppError('UNAUTHENTICATED');
  const token = cookies[0]!.slice('refresh_token='.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw new AppError('UNAUTHENTICATED');
  return token;
}
