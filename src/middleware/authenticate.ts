import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error';
import type { AuthService } from '../modules/auth/auth.service';

export function authenticate(service: AuthService): RequestHandler {
  return async (req, res, next) => {
    const token = /^Bearer (\S+)$/i.exec(req.get('Authorization') ?? '')?.[1];
    if (!token || token.length > 4096) throw new AppError('UNAUTHENTICATED');
    res.locals.user = await service.authenticate(token);
    next();
  };
}
