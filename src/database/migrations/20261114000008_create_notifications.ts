import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('notifications', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('user_id').notNullable();
    table.uuid('shipment_id').nullable();
    table.string('type', 50).notNullable();
    table.jsonb('payload').notNullable().defaultTo(knex.raw("'{}'::jsonb"));
    table.timestamp('read_at', { useTz: true, precision: 3 }).nullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('user_id', 'notifications_user_id_foreign')
      .references('id').inTable('users').onDelete('CASCADE');
    table.foreign('shipment_id', 'notifications_shipment_id_foreign')
      .references('id').inTable('shipments').onDelete('RESTRICT');
    table.index(['user_id', 'created_at', 'id'], 'notifications_user_created_index');
    table.index('shipment_id', 'notifications_shipment_id_index');
    table.check(`type IN (
      'SHIPMENT_STATUS_CHANGED', 'LEG_STATUS_CHANGED', 'CARRIER_ASSIGNED', 'SYSTEM_MESSAGE'
    )`, [], 'notifications_type_check');
    table.check("jsonb_typeof(payload) = 'object'", [], 'notifications_payload_object');
  });

  await knex.raw(`
    CREATE INDEX notifications_user_unread_index ON notifications (user_id, created_at, id)
    WHERE read_at IS NULL;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('notifications');
}
