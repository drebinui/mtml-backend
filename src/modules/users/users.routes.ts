import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate';
import { requireRoles } from '../../middleware/require-roles';
import type { AuthService } from '../auth/auth.service';
import { usersController } from './users.controller';
import type { UsersService } from './users.service';

export function usersRoutes(auth: AuthService, service: UsersService) {
  const router = Router();
  router.use(authenticate(auth));
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  router.use(requireRoles('super_admin', 'admin'));
  const controller = usersController(service);
  router.post('/', controller.create);
  router.get('/', controller.list);
  return router;
}
