import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate';
import { requireRoles } from '../../middleware/require-roles';
import type { AuthService } from '../auth/auth.service';
import { createLocationSchema, listLocationsSchema } from './locations.schema';
import type { LocationsService } from './locations.service';

type CurrentUser = Awaited<ReturnType<AuthService['authenticate']>>;

export function locationsRoutes(auth: AuthService, service: LocationsService) {
  const router = Router();
  router.use(authenticate(auth));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.post('/', requireRoles('admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const location = await service.create(user.organizationId, createLocationSchema.parse(req.body));
    res.status(201).json({ data: { location } });
  });
  router.get('/', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const result = await service.list(user.organizationId, listLocationsSchema.parse(req.query));
    res.json({ data: result });
  });
  return router;
}
