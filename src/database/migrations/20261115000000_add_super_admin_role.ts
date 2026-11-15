import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.raw('ALTER TABLE users DROP CONSTRAINT users_role_check');
  await knex.raw("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('super_admin', 'admin', 'dispatcher', 'customer'))");
}

export async function down(knex: Knex): Promise<void> {
  // Existing super administrators must be handled explicitly before reverting this constraint.
  await knex.raw('ALTER TABLE users DROP CONSTRAINT users_role_check');
  await knex.raw("ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'dispatcher', 'customer'))");
}
