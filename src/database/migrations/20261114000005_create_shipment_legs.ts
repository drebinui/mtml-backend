import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('shipment_legs', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('shipment_id').notNullable();
    table.integer('sequence').notNullable();
    table.string('transport_mode', 10).notNullable();
    table.uuid('carrier_id').nullable();
    table.uuid('origin_location_id').notNullable();
    table.uuid('destination_location_id').notNullable();
    table.string('status', 20).notNullable().defaultTo('PENDING');
    table.timestamp('planned_departure_at', { useTz: true, precision: 3 }).nullable();
    table.timestamp('planned_arrival_at', { useTz: true, precision: 3 }).nullable();
    table.timestamp('actual_departure_at', { useTz: true, precision: 3 }).nullable();
    table.timestamp('actual_arrival_at', { useTz: true, precision: 3 }).nullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('shipment_id', 'shipment_legs_shipment_id_foreign')
      .references('id').inTable('shipments').onDelete('RESTRICT');
    table.foreign('carrier_id', 'shipment_legs_carrier_id_foreign')
      .references('id').inTable('carriers').onDelete('RESTRICT');
    table.foreign('origin_location_id', 'shipment_legs_origin_location_id_foreign')
      .references('id').inTable('locations').onDelete('RESTRICT');
    table.foreign('destination_location_id', 'shipment_legs_destination_location_id_foreign')
      .references('id').inTable('locations').onDelete('RESTRICT');
    table.unique(['shipment_id', 'sequence'], 'shipment_legs_shipment_sequence_unique');
    // Supports the composite foreign key that binds an event's leg to its shipment.
    table.unique(['id', 'shipment_id'], 'shipment_legs_id_shipment_unique');
    table.index('carrier_id', 'shipment_legs_carrier_id_index');
    table.index('origin_location_id', 'shipment_legs_origin_location_id_index');
    table.index('destination_location_id', 'shipment_legs_destination_location_id_index');
    table.check('sequence > 0', [], 'shipment_legs_sequence_positive');
    table.check("transport_mode IN ('ROAD', 'AIR')", [], 'shipment_legs_transport_mode_check');
    table.check("status IN ('PENDING', 'READY', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')",
      [], 'shipment_legs_status_check');
    table.check('planned_arrival_at >= planned_departure_at', [], 'shipment_legs_planned_dates_check');
    table.check('actual_arrival_at >= actual_departure_at', [], 'shipment_legs_actual_dates_check');
  });

  await knex.raw(`
    CREATE FUNCTION shipment_legs_set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at := CURRENT_TIMESTAMP;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER shipment_legs_set_updated_at
    BEFORE UPDATE ON shipment_legs
    FOR EACH ROW
    EXECUTE FUNCTION shipment_legs_set_updated_at();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('shipment_legs');
  await knex.raw('DROP FUNCTION shipment_legs_set_updated_at()');
}
