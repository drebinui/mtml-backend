import type { Knex } from 'knex';

interface OrganizationRecord {
  id: string;
  name: string;
  created_at: Date;
  updated_at: Date;
}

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

  async create(trx: Knex.Transaction, name: string): Promise<OrganizationRecord> {
    const [organization] = await trx<OrganizationRecord>('organizations')
      .insert({ name }).returning(['id', 'name', 'created_at', 'updated_at']);
    return organization!;
  }
}
