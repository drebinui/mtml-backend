import { z } from 'zod';

export const shipmentStatus = z.enum(['DRAFT', 'PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
export const shipmentId = z.uuid();

export const createShipmentSchema = z.object({
  referenceNumber: z.string().trim().min(1).max(100),
  originLocationId: z.uuid().toLowerCase(),
  destinationLocationId: z.uuid().toLowerCase(),
  description: z.string().trim().max(10000).nullable().optional(),
}).strict();

const pageNumber = (max: number, fallback: number) => z.string().regex(/^[1-9]\d*$/)
  .transform(Number).pipe(z.number().int().max(max)).default(fallback);

export const listShipmentsSchema = z.object({
  page: pageNumber(1_000_000, 1),
  pageSize: pageNumber(100, 20),
  status: shipmentStatus.optional(),
  referenceNumber: z.string().trim().min(1).max(100).optional(),
}).strict();

export type CreateShipment = z.infer<typeof createShipmentSchema>;
export type ListShipments = z.infer<typeof listShipmentsSchema>;
