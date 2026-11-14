import type { Knex } from 'knex';

interface NewUser {
  organization_id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  role: 'admin' | 'dispatcher' | 'customer';
}

export class UsersRepository {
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
