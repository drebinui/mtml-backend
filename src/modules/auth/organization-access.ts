import { z } from 'zod';
import type { UserRole } from './roles';

export interface OrganizationActor {
  id: string;
  organizationId: string;
  role: UserRole;
}

// Null is an internal global scope, never a client-supplied organization identifier.
export type OrganizationScope = string | null;

export function organizationScope(actor: OrganizationActor): OrganizationScope {
  return actor.role === 'super_admin' ? null : actor.organizationId;
}

// Existing tenant APIs keep rejecting organization selection for company-scoped roles.
export function organizationInput(actor: OrganizationActor, input: unknown) {
  if (actor.role !== 'super_admin') return { organizationId: undefined, data: input };
  const { organizationId, ...data } = z.object({ organizationId: z.uuid().toLowerCase().optional() })
    .passthrough().parse(input);
  return { organizationId, data };
}
