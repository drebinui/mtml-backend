import { z } from 'zod';

export const userRole = z.enum(['super_admin', 'admin', 'dispatcher', 'customer']);
export type UserRole = z.infer<typeof userRole>;
