import { z } from 'zod';
import { paginationSchema } from '../../utils/pagination.schema';

export const locationType = z.enum(['CITY', 'WAREHOUSE', 'AIRPORT', 'OTHER']);
const countryCode = z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/);
const iataCode = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/);
const city = z.string().trim().min(1).max(100);

export const createLocationSchema = z.object({
  name: z.string().trim().min(1).max(255),
  type: locationType,
  countryCode,
  city: city.nullable().optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  iataCode: iataCode.nullable().optional(),
}).strict().refine((input) => !input.iataCode || input.type === 'AIRPORT', {
  path: ['iataCode'], message: 'IATA code is only allowed for airports',
});

const pageNumber = (max: number, fallback: number) => z.string().regex(/^[1-9]\d*$/)
  .transform(Number).pipe(z.number().int().max(max)).default(fallback);

export const listLocationsSchema = z.object({
  page: pageNumber(1_000_000, 1),
  pageSize: pageNumber(100, 20),
  type: locationType.optional(),
  countryCode: countryCode.optional(),
  city: city.optional(),
  iataCode: iataCode.optional(),
}).strict();

export const locationListResultSchema = z.object({
  locations: z.array(z.object({
    id: z.uuid(), organizationId: z.uuid().nullable(), name: z.string(), type: locationType,
    countryCode: z.string(), city: z.string().nullable(),
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
    iataCode: z.string().nullable(), createdAt: z.iso.datetime(), updatedAt: z.iso.datetime(),
  }).strict()),
  pagination: paginationSchema,
}).strict();

export type CreateLocation = z.infer<typeof createLocationSchema>;
export type ListLocations = z.infer<typeof listLocationsSchema>;
export type LocationType = z.infer<typeof locationType>;
