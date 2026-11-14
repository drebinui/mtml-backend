import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('shipment_events', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('shipment_id').notNullable();
    table.uuid('shipment_leg_id').nullable();
    table.string('event_type', 50).notNullable();
    table.text('description').nullable();
    table.jsonb('metadata').notNullable().defaultTo(knex.raw("'{}'::jsonb"));
    table.uuid('created_by').nullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('shipment_id', 'shipment_events_shipment_id_foreign')
      .references('id').inTable('shipments').onDelete('RESTRICT');
    table.foreign(['shipment_leg_id', 'shipment_id'], 'shipment_events_leg_shipment_foreign')
      .references(['id', 'shipment_id']).inTable('shipment_legs').onDelete('RESTRICT');
    table.foreign('created_by', 'shipment_events_created_by_foreign')
      .references('id').inTable('users').onDelete('RESTRICT');
    table.index(['shipment_id', 'created_at', 'id'], 'shipment_events_shipment_created_index');
    table.index(['shipment_leg_id', 'shipment_id'], 'shipment_events_leg_shipment_index');
    table.index('created_by', 'shipment_events_created_by_index');
    table.check(`event_type IN (
      'SHIPMENT_CREATED', 'SHIPMENT_STATUS_CHANGED', 'LEG_CREATED',
      'LEG_STATUS_CHANGED', 'CARRIER_ASSIGNED'
    )`, [], 'shipment_events_event_type_check');
    table.check("jsonb_typeof(metadata) = 'object'", [], 'shipment_events_metadata_object');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('shipment_events');
}
