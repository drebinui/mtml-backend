import type { Knex } from 'knex';
import type { UserRole } from '../auth/roles';
import type { ListUsers } from './users.schema';

interface NewUser {
  organization_id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  role: UserRole;
}

export interface UserRecord extends Omit<NewUser, 'password_hash'> {
  id: string;
  created_at: Date;
  updated_at: Date;
}

const publicColumns = ['id', 'organization_id', 'email', 'first_name', 'last_name', 'role', 'created_at', 'updated_at'];

export class UsersRepository {
  async insert(trx: Knex.Transaction, user: NewUser): Promise<UserRecord> {
    const [created] = await trx('users').insert(user).returning<UserRecord[]>(publicColumns);
    return created!;
  }

  async list(trx: Knex.Transaction, organizationId: string | null, filter: ListUsers) {
    const query = trx('users');
    if (organizationId !== null) query.where({ organization_id: organizationId });
    if (filter.role) query.where({ role: filter.role });
    if (filter.email) query.whereRaw('lower(email) = ?', [filter.email]);
    const rows = await query.clone().select<UserRecord[]>(publicColumns)
      .orderBy('created_at', 'desc').orderBy('id', 'desc')
      .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
    const [count] = await query.clone().count<{ total: string }[]>('* as total');
    return { rows, total: Number(count!.total) };
  }

  async lockForBootstrap(trx: Knex.Transaction): Promise<void> {
    await trx.raw('LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE');
  }

  async exists(trx: Knex.Transaction): Promise<boolean> {
    return Boolean(await trx('users').first('id'));
  }

  async create(trx: Knex.Transaction, user: NewUser): Promise<{ id: string }> {
    const [created] = await trx<NewUser & { id: string }>('users').insert(user).returning('id');
    return created!;
  }
}
