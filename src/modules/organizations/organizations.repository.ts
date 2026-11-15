import type { Knex } from 'knex';

export class OrganizationsRepository {
  async lock(trx: Knex.Transaction, id: string): Promise<boolean> {
    return Boolean(await trx('organizations').where({ id }).forKeyShare().first('id'));
  }

  async lockForBootstrap(trx: Knex.Transaction): Promise<void> {
    await trx.raw('LOCK TABLE organizations IN SHARE ROW EXCLUSIVE MODE');
  }

  async exists(trx: Knex.Transaction): Promise<boolean> {
    return Boolean(await trx('organizations').first('id'));
  }

  async create(trx: Knex.Transaction, name: string): Promise<{ id: string }> {
    const [organization] = await trx<{ id: string; name: string }>('organizations')
      .insert({ name }).returning('id');
    return organization!;
  }
}
