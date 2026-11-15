import { z } from 'zod';
import { createUserSchema } from '../users/users.schema';

export const signupSchema = createUserSchema.omit({ organizationId: true, role: true }).extend({
  organizationName: z.string().trim().min(1).max(255),
}).strict();

export type SignupInput = z.infer<typeof signupSchema>;
