import { z } from 'zod';

export const transportMode = z.enum(['ROAD', 'AIR']);

export const createCarrierSchema = z.object({
  name: z.string().trim().min(1).max(255),
  transportMode,
}).strict();

const pageNumber = (max: number, fallback: number) => z.string().regex(/^[1-9]\d*$/)
  .transform(Number).pipe(z.number().int().max(max)).default(fallback);

export const listCarriersSchema = z.object({
  page: pageNumber(1_000_000, 1),
  pageSize: pageNumber(100, 20),
  transportMode: transportMode.optional(),
}).strict();

export type CreateCarrier = z.infer<typeof createCarrierSchema>;
export type ListCarriers = z.infer<typeof listCarriersSchema>;
export type TransportMode = z.infer<typeof transportMode>;
