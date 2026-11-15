import { organizationScope } from '../auth/organization-access';
import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../../middleware/authenticate';
import { requireRoles } from '../../middleware/require-roles';
import type { AuthService } from '../auth/auth.service';
import { createLegEventSchema, createLegSchema, listLegsSchema, updateLegSchema } from './shipment-legs.schema';
import type { ShipmentLegsService } from './shipment-legs.service';

type CurrentUser = Awaited<ReturnType<AuthService['authenticate']>>;

export function shipmentLegsRoutes(auth: AuthService, service: ShipmentLegsService) {
  const router = Router({ mergeParams: true });
  router.use(authenticate(auth));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.post<{ shipmentId: string }>('/', requireRoles('super_admin', 'admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const shipmentId = z.uuid().parse(req.params.shipmentId);
    const leg = await service.create(user, shipmentId, createLegSchema.parse(req.body));
    res.status(201).json({ data: { leg } });
  });
  router.get<{ shipmentId: string }>('/', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const shipmentId = z.uuid().parse(req.params.shipmentId);
    const result = await service.list(organizationScope(user), shipmentId, listLegsSchema.parse(req.query));
    res.json({ data: result });
  });
  return router;
}

export function legRoutes(auth: AuthService, service: ShipmentLegsService) {
  const router = Router();
  router.use(authenticate(auth));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/:id', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const leg = await service.get(organizationScope(user), z.uuid().parse(req.params.id));
    res.json({ data: { leg } });
  });
  router.patch('/:id', requireRoles('super_admin', 'admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const leg = await service.update(user, z.uuid().parse(req.params.id), updateLegSchema.parse(req.body));
    res.json({ data: { leg } });
  });
  router.post('/:id/events', requireRoles('super_admin', 'admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const event = await service.recordEvent(user, z.uuid().parse(req.params.id), createLegEventSchema.parse(req.body));
    res.status(201).json({ data: { event } });
  });
  return router;
}
