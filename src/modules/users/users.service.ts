import type { Knex } from 'knex';
import { AppError } from '../../errors/app-error';
import type { OrganizationActor } from '../auth/organization-access';
import { hashPassword } from '../auth/password';
import { OrganizationsRepository } from '../organizations/organizations.repository';
import { UsersRepository, type UserRecord } from './users.repository';
import type { CreateUser, ListUsers } from './users.schema';

function userDto(row: UserRecord) {
  return { id: row.id, organizationId: row.organization_id, email: row.email,
    firstName: row.first_name, lastName: row.last_name, role: row.role,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

export class UsersService {
  constructor(private readonly db: Knex, private readonly users = new UsersRepository(),
    private readonly organizations = new OrganizationsRepository()) {}

  private scope(actor: OrganizationActor, requested?: string) {
    if (actor.role !== 'admin' && actor.role !== 'super_admin') throw new AppError('FORBIDDEN');
    if (actor.role === 'super_admin') return requested ?? null;
    if (requested !== undefined && requested !== actor.organizationId) throw new AppError('FORBIDDEN');
    return actor.organizationId;
  }

  async create(actor: OrganizationActor, input: CreateUser) {
    const organizationId = this.scope(actor, input.organizationId) ?? actor.organizationId;
    if (input.role === 'super_admin' && actor.role !== 'super_admin') throw new AppError('FORBIDDEN');
    // Expensive password derivation stays outside database transactions and row locks.
    const passwordHash = await hashPassword(input.password);
    try {
      return await this.db.transaction(async (trx) => {
        if (!await this.organizations.lock(trx, organizationId)) throw new AppError('NOT_FOUND');
        const user = await this.users.insert(trx, { organization_id: organizationId,
          email: input.email, first_name: input.firstName, last_name: input.lastName,
          role: input.role, password_hash: passwordHash });
        return userDto(user);
      });
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'users_email_lower_unique') throw new AppError('CONFLICT');
      throw error;
    }
  }

  async list(actor: OrganizationActor, filter: ListUsers) {
    const scope = this.scope(actor, filter.organizationId);
    return this.db.transaction(async (trx) => {
      const { rows, total } = await this.users.list(trx, scope, filter);
      return { users: rows.map(userDto), pagination: { page: filter.page, pageSize: filter.pageSize,
        total, totalPages: Math.ceil(total / filter.pageSize) } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  }
}
