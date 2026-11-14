import type { RequestHandler } from 'express';
import { AppError } from '../errors/app-error';
import type { AuthUser } from '../modules/auth/auth.repository';

export type Role = AuthUser['role'];

export function requireRoles(...roles: Role[]): RequestHandler {
  return (_req, res, next) => {
    const user: { role: Role } | undefined = res.locals.user;
    if (!user) throw new AppError('UNAUTHENTICATED');
    if (!roles.includes(user.role)) throw new AppError('FORBIDDEN');
    next();
  };
}
