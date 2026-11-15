import { organizationInput, organizationScope } from '../auth/organization-access';
import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate';
import { requireRoles } from '../../middleware/require-roles';
import type { AuthService } from '../auth/auth.service';
import {
  createShipmentSchema, listEventsSchema, listShipmentsSchema, shipmentId, updateShipmentSchema,
} from './shipments.schema';
import type { ShipmentsService } from './shipments.service';

type CurrentUser = Awaited<ReturnType<AuthService['authenticate']>>;

export function shipmentsRoutes(auth: AuthService, service: ShipmentsService) {
  const router = Router();
  router.use(authenticate(auth));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.post('/', requireRoles('super_admin', 'admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const selected = organizationInput(user, req.body);
    const shipment = await service.create({ ...user, organizationId: selected.organizationId ?? user.organizationId }, createShipmentSchema.parse(selected.data));
    res.status(201).location(`/api/v1/shipments/${shipment.id}`).json({ data: { shipment } });
  });
  router.get('/', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const selected = organizationInput(user, req.query);
    const result = await service.list(selected.organizationId ?? organizationScope(user), listShipmentsSchema.parse(selected.data));
    res.json({ data: result });
  });
  router.get('/:id', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const shipment = await service.get(organizationScope(user), shipmentId.parse(req.params.id));
    res.json({ data: { shipment } });
  });
  router.get('/:id/events', async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const result = await service.events(organizationScope(user), shipmentId.parse(req.params.id), listEventsSchema.parse(req.query));
    res.json({ data: result });
  });
  router.patch('/:id', requireRoles('super_admin', 'admin', 'dispatcher'), async (req, res) => {
    const user = res.locals.user as CurrentUser;
    const shipment = await service.update(user, shipmentId.parse(req.params.id), updateShipmentSchema.parse(req.body));
    res.json({ data: { shipment } });
  });
  return router;
}
