import type { Knex } from 'knex';

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable('locations', (table) => {
    table.uuid('id').primary().defaultTo(knex.raw('gen_random_uuid()'));
    table.uuid('organization_id').nullable();
    table.string('name', 255).notNullable();
    table.string('type', 20).notNullable();
    table.string('country_code', 2).notNullable();
    table.string('city', 100).nullable();
    table.double('latitude').notNullable();
    table.double('longitude').notNullable();
    table.string('iata_code', 3).nullable();
    table.timestamp('created_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.timestamp('updated_at', { useTz: true, precision: 3 }).notNullable()
      .defaultTo(knex.fn.now());
    table.foreign('organization_id', 'locations_organization_id_foreign')
      .references('id').inTable('organizations').onDelete('RESTRICT');
    table.index('organization_id', 'locations_organization_id_index');
    table.check("name ~ '[^[:space:]]'", [], 'locations_name_not_blank');
    table.check("type IN ('CITY', 'WAREHOUSE', 'AIRPORT', 'OTHER')", [], 'locations_type_check');
    table.check("country_code ~ '^[A-Z]{2}$'", [], 'locations_country_code_check');
    table.check("city IS NULL OR city ~ '[^[:space:]]'", [], 'locations_city_not_blank');
    table.check('latitude BETWEEN -90 AND 90', [], 'locations_latitude_check');
    table.check('longitude BETWEEN -180 AND 180', [], 'locations_longitude_check');
    table.check("iata_code IS NULL OR iata_code ~ '^[A-Z]{3}$'", [], 'locations_iata_code_check');
    table.check("iata_code IS NULL OR type = 'AIRPORT'", [], 'locations_iata_airport_only');
  });

  await knex.raw(`
    CREATE UNIQUE INDEX locations_global_iata_unique ON locations (iata_code)
    WHERE organization_id IS NULL AND iata_code IS NOT NULL;

    CREATE UNIQUE INDEX locations_organization_iata_unique ON locations (organization_id, iata_code)
    WHERE organization_id IS NOT NULL AND iata_code IS NOT NULL;
  `);

  await knex.raw(`
    CREATE FUNCTION locations_set_updated_at()
    RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      NEW.updated_at := CURRENT_TIMESTAMP;
      RETURN NEW;
    END;
    $$;

    CREATE TRIGGER locations_set_updated_at
    BEFORE UPDATE ON locations
    FOR EACH ROW
    EXECUTE FUNCTION locations_set_updated_at();
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTable('locations');
  await knex.raw('DROP FUNCTION locations_set_updated_at()');
}

