import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('shipments', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('organization_id').notNullable();
    table.string('reference_number', 100).notNullable();
    table.uuid('origin_location_id').notNullable();
    table.uuid('destination_location_id').notNullable();
    table.string('status', 20).notNullable().defaultTo('DRAFT');
    table.text('description').nullable();
    table.uuid('created_by').notNullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('organization_id', 'shipments_organization_id_foreign')
      .references('id').inTable('organizations').onDelete('RESTRICT');
    table.foreign('origin_location_id', 'shipments_origin_location_id_foreign')
      .references('id').inTable('locations').onDelete('RESTRICT');
    table.foreign('destination_location_id', 'shipments_destination_location_id_foreign')
      .references('id').inTable('locations').onDelete('RESTRICT');
    table.foreign('created_by', 'shipments_created_by_foreign')
      .references('id').inTable('users').onDelete('RESTRICT');
    table.unique(['organization_id', 'reference_number'], 'shipments_organization_reference_unique');
    table.index(['organization_id', 'created_at', 'id'], 'shipments_organization_created_index');
    table.index('origin_location_id', 'shipments_origin_location_id_index');
    table.index('destination_location_id', 'shipments_destination_location_id_index');
    table.index('created_by', 'shipments_created_by_index');
    table.check("reference_number ~ '[^[:space:]]'", [], 'shipments_reference_number_not_blank');
    table.check("status IN ('DRAFT', 'PLANNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')",
      [], 'shipments_status_check');
  });

  await knex.raw(`
    CREATE FUNCTION shipments_set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at := CURRENT_TIMESTAMP;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER shipments_set_updated_at
    BEFORE UPDATE ON shipments
    FOR EACH ROW
    EXECUTE FUNCTION shipments_set_updated_at();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('shipments');
  await knex.raw('DROP FUNCTION shipments_set_updated_at()');
}
