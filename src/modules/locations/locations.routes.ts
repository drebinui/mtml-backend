import { organizationInput, organizationScope } from '../auth/organization-access';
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

  router.post('/', requireRoles('super_admin', 'admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const selected = organizationInput(user, req.body);
    const location = await service.create(selected.organizationId ?? user.organizationId, createLocationSchema.parse(selected.data));
    res.status(201).json({ data: { location } });
  });
  router.get('/', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const selected = organizationInput(user, req.query);
    const result = await service.list(selected.organizationId ?? organizationScope(user), listLocationsSchema.parse(selected.data));
    res.json({ data: result });
  });
  return router;
}
