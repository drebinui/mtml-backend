import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('tracking_positions', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('shipment_id').notNullable();
    table.uuid('shipment_leg_id').nullable();
    table.double('latitude').notNullable();
    table.double('longitude').notNullable();
    table.timestamp('recorded_at', { useTz: true, precision: 3 }).notNullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('shipment_id', 'tracking_positions_shipment_id_foreign')
      .references('id').inTable('shipments').onDelete('RESTRICT');
    table.foreign(['shipment_leg_id', 'shipment_id'], 'tracking_positions_leg_shipment_foreign')
      .references(['id', 'shipment_id']).inTable('shipment_legs').onDelete('RESTRICT');
    table.index(['shipment_id', 'recorded_at', 'id'], 'tracking_positions_shipment_recorded_index');
    table.index(['shipment_leg_id', 'recorded_at', 'id'], 'tracking_positions_leg_recorded_index');
    table.check('latitude BETWEEN -90 AND 90', [], 'tracking_positions_latitude_check');
    table.check('longitude BETWEEN -180 AND 180', [], 'tracking_positions_longitude_check');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('tracking_positions');
}
