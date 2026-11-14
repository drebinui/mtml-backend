import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('users', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('organization_id').notNullable();
    table.string('email', 254).notNullable();
    table.text('password_hash').notNullable();
    table.string('first_name', 100).notNullable();
    table.string('last_name', 100).notNullable();
    table.string('role', 20).notNullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('organization_id', 'users_organization_id_foreign')
      .references('id').inTable('organizations').onDelete('RESTRICT');
    table.index('organization_id', 'users_organization_id_index');
    table.check("email ~ '[^[:space:]]'", [], 'users_email_not_blank');
    table.check("first_name ~ '[^[:space:]]'", [], 'users_first_name_not_blank');
    table.check("last_name ~ '[^[:space:]]'", [], 'users_last_name_not_blank');
    table.check("role IN ('admin', 'dispatcher', 'customer')", [], 'users_role_check');
  });

  await knex.raw('CREATE UNIQUE INDEX users_email_lower_unique ON users (lower(email))');

  await knex.raw(`
    CREATE FUNCTION users_set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at := CURRENT_TIMESTAMP;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER users_set_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW
    EXECUTE FUNCTION users_set_updated_at();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('users');
  await knex.raw('DROP FUNCTION users_set_updated_at()');
}

