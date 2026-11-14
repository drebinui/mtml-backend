import { z } from 'zod';
import { transportMode } from '../carriers/carriers.schema';

export const legStatus = z.enum(['PENDING', 'READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED']);
const plannedDate = z.iso.datetime({ offset: true }).transform((value) => new Date(value)).nullable().optional();

const legFields = z.object({
  sequence: z.number().int().min(1).max(2147483647),
  transportMode,
  originLocationId: z.uuid().toLowerCase(),
  destinationLocationId: z.uuid().toLowerCase(),
  carrierId: z.uuid().toLowerCase().nullable().optional(),
  plannedDepartureAt: plannedDate,
  plannedArrivalAt: plannedDate,
}).strict();

export const createLegSchema = legFields.refine((input) => !input.plannedDepartureAt || !input.plannedArrivalAt
  || input.plannedArrivalAt >= input.plannedDepartureAt, {
  path: ['plannedArrivalAt'], message: 'Arrival must not precede departure',
});

export const updateLegSchema = legFields.partial().extend({
  status: legStatus.optional(),
  actualDepartureAt: plannedDate,
  actualArrivalAt: plannedDate,
}).refine((input) => Object.keys(input).length > 0, 'At least one field is required');

const description = z.string().trim().min(1).max(2000).nullable().optional();
export const createLegEventSchema = z.discriminatedUnion('eventType', [
  z.object({
    eventType: z.literal('LEG_STATUS_CHANGED'),
    metadata: z.object({ status: legStatus }).strict(),
    description,
  }).strict(),
  z.object({
    eventType: z.literal('CARRIER_ASSIGNED'),
    metadata: z.object({ carrierId: z.uuid().toLowerCase().nullable() }).strict(),
    description,
  }).strict(),
]);

const pageNumber = (max: number, fallback: number) => z.string().regex(/^[1-9]\d*$/)
  .transform(Number).pipe(z.number().int().max(max)).default(fallback);

export const listLegsSchema = z.object({
  page: pageNumber(1_000_000, 1),
  pageSize: pageNumber(100, 20),
  status: legStatus.optional(),
  transportMode: transportMode.optional(),
}).strict();

export type CreateLeg = z.infer<typeof createLegSchema>;
export type ListLegs = z.infer<typeof listLegsSchema>;
export type LegStatus = z.infer<typeof legStatus>;
export type UpdateLeg = z.infer<typeof updateLegSchema>;
export type CreateLegEvent = z.infer<typeof createLegEventSchema>;
