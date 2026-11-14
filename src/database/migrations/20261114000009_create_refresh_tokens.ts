import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('refresh_tokens', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('user_id').notNullable();
    table.uuid('family_id').notNullable();
    table.string('token_hash', 64).notNullable();
    table.timestamp('expires_at', { useTz: true, precision: 3 }).notNullable();
    table.timestamp('revoked_at', { useTz: true, precision: 3 }).nullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('user_id', 'refresh_tokens_user_id_foreign')
      .references('id').inTable('users').onDelete('CASCADE');
    table.unique('token_hash', 'refresh_tokens_token_hash_unique');
    table.index('user_id', 'refresh_tokens_user_id_index');
    table.index('family_id', 'refresh_tokens_family_id_index');
    table.index('expires_at', 'refresh_tokens_expires_at_index');
    table.check("token_hash ~ '^[0-9a-f]{64}$'", [], 'refresh_tokens_token_hash_check');
    table.check('expires_at > created_at', [], 'refresh_tokens_expiration_check');
    table.check('revoked_at IS NULL OR revoked_at >= created_at', [], 'refresh_tokens_revocation_check');
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('refresh_tokens');
}
