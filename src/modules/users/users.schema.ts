import { z } from 'zod';
import { userRole } from '../auth/roles';

export const createUserSchema = z.object({
  organizationId: z.uuid().toLowerCase().optional(),
  email: z.string().trim().toLowerCase().email().max(254),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  password: z.string().min(8).max(128).refine((value) => /\S/u.test(value)),
  role: userRole,
}).strict();

const pageNumber = (max: number, fallback: number) => z.string().regex(/^[1-9]\d*$/)
  .transform(Number).pipe(z.number().int().max(max)).default(fallback);

export const listUsersSchema = z.object({
  page: pageNumber(1_000_000, 1),
  pageSize: pageNumber(100, 20),
  organizationId: z.uuid().toLowerCase().optional(),
  role: userRole.optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
}).strict();

export type CreateUser = z.infer<typeof createUserSchema>;
export type ListUsers = z.infer<typeof listUsersSchema>;
