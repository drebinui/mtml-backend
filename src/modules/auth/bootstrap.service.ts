import type { Knex } from 'knex';
import { z } from 'zod';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { UsersRepository } from '../users/users.repository';
import { hashPassword } from './password';

export const bootstrapSchema = z.object({
  organizationName: z.string().trim().min(1).max(255),
  email: z.string().trim().toLowerCase().email().max(254),
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  // Preserve spaces and Unicode exactly; never trim or normalize passwords.
  password: z.string().min(8).max(128).refine((value) => /\S/u.test(value)),
  role: z.enum(['admin', 'super_admin']).optional(),
});

export type BootstrapInput = z.input<typeof bootstrapSchema>;

export class BootstrapAlreadyCompletedError extends Error {
  constructor() {
    super('Bootstrap requires an empty organizations and users database. No records were changed.');
  }
}

export class BootstrapService {
  constructor(
    private readonly db: Knex,
    private readonly organizations = new OrganizationsRepository(),
    private readonly users = new UsersRepository(),
  ) {}

  async createFirstAdmin(input: BootstrapInput): Promise<{ organizationId: string; userId: string }> {
    const data = bootstrapSchema.safeParse(input);
    if (!data.success) {
      const fields = [...new Set(data.error.issues.map((issue) => issue.path.join('.')))];
      throw new Error(`Invalid bootstrap input. Check: ${fields.join(', ')}`);
    }
    const { organizationName, email, firstName, lastName, password } = data.data;
    // Keep the expensive derivation outside the transaction and its locks.
    const passwordHash = await hashPassword(password);

    return this.db.transaction(async (trx) => {
      await this.organizations.lockForBootstrap(trx);
      await this.users.lockForBootstrap(trx);
      if (await this.organizations.exists(trx) || await this.users.exists(trx)) {
        throw new BootstrapAlreadyCompletedError();
      }
      const organization = await this.organizations.create(trx, organizationName);
      const user = await this.users.create(trx, {
        organization_id: organization.id,
        email,
        password_hash: passwordHash,
        first_name: firstName,
        last_name: lastName,
        role: data.data.role ?? 'admin',
      });
      return { organizationId: organization.id, userId: user.id };
    });
  }
}
