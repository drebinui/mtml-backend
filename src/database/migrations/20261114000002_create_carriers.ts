import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('carriers', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('organization_id').nullable();
    table.string('name', 255).notNullable();
    table.string('transport_mode', 10).notNullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('organization_id', 'carriers_organization_id_foreign')
      .references('id').inTable('organizations').onDelete('RESTRICT');
    table.index('organization_id', 'carriers_organization_id_index');
    table.check("name ~ '[^[:space:]]'", [], 'carriers_name_not_blank');
    table.check("transport_mode IN ('ROAD', 'AIR')", [], 'carriers_transport_mode_check');
  });

  await knex.raw(`
    CREATE FUNCTION carriers_set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at := CURRENT_TIMESTAMP;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER carriers_set_updated_at
    BEFORE UPDATE ON carriers
    FOR EACH ROW
    EXECUTE FUNCTION carriers_set_updated_at();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('carriers');
  await knex.raw('DROP FUNCTION carriers_set_updated_at()');
}

