import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate';
import { requireRoles } from '../../middleware/require-roles';
import type { AuthService } from '../auth/auth.service';
import { createCarrierSchema, listCarriersSchema } from './carriers.schema';
import type { CarriersService } from './carriers.service';

type CurrentUser = Awaited<ReturnType<AuthService['authenticate']>>;

export function carriersRoutes(auth: AuthService, service: CarriersService) {
  const router = Router();
  router.use(authenticate(auth));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.post('/', requireRoles('admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const carrier = await service.create(user.organizationId, createCarrierSchema.parse(req.body));
    res.status(201).json({ data: { carrier } });
  });
  router.get('/', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const result = await service.list(user.organizationId, listCarriersSchema.parse(req.query));
    res.json({ data: result });
  });
  return router;
}
