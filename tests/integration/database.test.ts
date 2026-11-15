import knex, { type Knex } from 'knex';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env-schema';
import { createDatabaseConfig } from '../../src/database/config';
import * as organizationsMigration from '../../src/database/migrations/20261114000000_create_organizations';
import * as usersMigration from '../../src/database/migrations/20261114000001_create_users';
import * as carriersMigration from '../../src/database/migrations/20261114000002_create_carriers';
import * as locationsMigration from '../../src/database/migrations/20261114000003_create_locations';
import * as shipmentsMigration from '../../src/database/migrations/20261114000004_create_shipments';
import * as shipmentLegsMigration from '../../src/database/migrations/20261114000005_create_shipment_legs';
import * as shipmentEventsMigration from '../../src/database/migrations/20261114000006_create_shipment_events';
import * as trackingPositionsMigration from '../../src/database/migrations/20261114000007_create_tracking_positions';
import * as notificationsMigration from '../../src/database/migrations/20261114000008_create_notifications';
import * as refreshTokensMigration from '../../src/database/migrations/20261114000009_create_refresh_tokens';
import * as superAdminMigration from '../../src/database/migrations/20261115000000_add_super_admin_role';

const databaseUrl = process.env.TEST_DATABASE_URL;
const migrations: Record<string, Knex.Migration> = {
  '20261114000000_create_organizations.js': organizationsMigration,
  '20261114000001_create_users.js': usersMigration,
  '20261114000002_create_carriers.js': carriersMigration,
  '20261114000003_create_locations.js': locationsMigration,
  '20261114000004_create_shipments.js': shipmentsMigration,
  '20261114000005_create_shipment_legs.js': shipmentLegsMigration,
  '20261114000006_create_shipment_events.js': shipmentEventsMigration,
  '20261114000007_create_tracking_positions.js': trackingPositionsMigration,
  '20261114000008_create_notifications.js': notificationsMigration,
  '20261114000009_create_refresh_tokens.js': refreshTokensMigration,
  '20261115000000_add_super_admin_role.js': superAdminMigration,
};
const migrationNames = Object.keys(migrations);

describe.skipIf(!databaseUrl)('PostgreSQL foundation and migrations', () => {
  let db: Knex;
  const schema = `organizations_test_${randomUUID().replaceAll('-', '')}`;

  async function userFixture() {
    const [organization] = await db('organizations').insert({ name: 'Shipment owner' }).returning('id');
    const [user] = await db('users').insert({
      organization_id: organization.id, email: `${organization.id}@example.com`,
      password_hash: 'test-only-hash', first_name: 'Test', last_name: 'Dispatcher', role: 'dispatcher',
    }).returning(['id', 'organization_id']);
    return user;
  }

  async function shipmentFixture() {
    const user = await userFixture();
    const locations = await db('locations').insert(['Origin', 'Destination'].map((name) => ({
      name, type: 'WAREHOUSE', country_code: 'MD', latitude: 47, longitude: 29,
    }))).returning('id');
    const shipmentData = {
      organization_id: user.organization_id, reference_number: 'SHP-001', created_by: user.id,
      origin_location_id: locations[0].id, destination_location_id: locations[1].id,
    };
    const [shipment] = await db('shipments').insert(shipmentData).returning('*');
    const legData = {
      shipment_id: shipment.id, sequence: 1, transport_mode: 'ROAD',
      origin_location_id: locations[0].id, destination_location_id: locations[1].id,
    };
    return { shipmentData, shipment, legData };
  }

  beforeAll(async () => {
    const url = new URL(databaseUrl!);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || !url.pathname.endsWith('_test')) {
      throw new Error('Integration tests require a local dedicated database ending in _test.');
    }

    const env = parseEnv({
      NODE_ENV: 'test', APP_ENV: 'local', DATABASE_URL: databaseUrl!,
      REDIS_URL: 'redis://localhost:6379', DB_STATEMENT_TIMEOUT_MS: '5000',
    });
    const config = createDatabaseConfig(env);
    db = knex({
      ...config,
      searchPath: [schema],
      migrations: {
        tableName: 'knex_migrations',
        schemaName: schema,
        // Load the source directly so tests do not depend on a previous build.
        migrationSource: {
          getMigrations: async () => migrationNames,
          getMigrationName: (name: string) => name,
          getMigration: async (name: string) => migrations[name]!,
        },
      },
    });
    await db.schema.createSchema(schema);
  });

  afterAll(async () => {
    if (db) {
      try {
        await db.schema.dropSchemaIfExists(schema, true);
      } finally {
        await db.destroy();
      }
    }
  });

  it('connects and applies PostgreSQL session timeouts', async () => {
    const result = await db.raw("SELECT current_setting('statement_timeout') AS statement, current_setting('idle_in_transaction_session_timeout') AS idle, current_setting('TimeZone') AS timezone");
    expect(result.rows[0]).toEqual({ statement: '5s', idle: '30s', timezone: 'UTC' });
  });

  it('cancels a slow query and keeps the connection usable', async () => {
    await expect(db.transaction(async (trx) => {
      await trx.raw("SET LOCAL statement_timeout = '100ms'");
      await trx.raw('SELECT pg_sleep(0.3)');
    })).rejects.toMatchObject({ code: '57014' });
    expect((await db.raw('SELECT 1 AS value')).rows[0].value).toBe(1);
  });

  it('applies migrations once and records their metadata', async () => {
    const [, applied] = await db.migrate.latest();
    expect(applied).toEqual(migrationNames);
    expect(await db.schema.hasTable('knex_migrations')).toBe(true);
    const [, appliedAgain] = await db.migrate.latest();
    expect(appliedAgain).toEqual([]);
  });

  it('generates UUIDs and timestamps and allows duplicate organization names', async () => {
    const rows = await db('organizations').insert([{ name: 'MTMS' }, { name: 'MTMS' }]).returning('*');
    expect(rows).toHaveLength(2);
    expect(rows[0].id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(rows[0].id).not.toBe(rows[1].id);
    expect(rows[0].created_at).toBeInstanceOf(Date);
    expect(rows[0].updated_at).toEqual(rows[0].created_at);
    await expect(db('organizations').insert({ id: rows[0].id, name: 'Duplicate ID' }))
      .rejects.toMatchObject({ code: '23505' });
  });

  it.each(['', '   ', '\t\n'])('rejects a blank name (%j)', async (name) => {
    await expect(db('organizations').insert({ name })).rejects.toMatchObject({ code: '23514' });
  });

  it('enforces required columns and the name length limit', async () => {
    for (const column of ['id', 'name', 'created_at', 'updated_at']) {
      await expect(db('organizations').insert({ name: 'Required fields', [column]: null }))
        .rejects.toMatchObject({ code: '23502' });
    }
    await db('organizations').insert({ name: 'x'.repeat(255) });
    await expect(db('organizations').insert({ name: 'x'.repeat(256) }))
      .rejects.toMatchObject({ code: '22001' });
  });

  it('stores both timestamps with time zones and millisecond precision', async () => {
    const columns = await db('information_schema.columns')
      .where({ table_schema: schema, table_name: 'organizations' })
      .whereIn('column_name', ['created_at', 'updated_at'])
      .select('column_name', 'data_type', 'datetime_precision');
    expect(columns).toHaveLength(2);
    for (const column of columns) {
      expect(column.data_type).toBe('timestamp with time zone');
      expect(column.datetime_precision).toBe(3);
    }
    await db.transaction(async (trx) => {
      await trx.raw("SET LOCAL TIME ZONE 'Europe/Chisinau'");
      const [row] = await trx('organizations').insert({
        name: 'Offset timestamp', created_at: '2026-01-15T12:30:00.123+02:00',
      }).returning('*');
      expect(row.created_at.toISOString()).toBe('2026-01-15T10:30:00.123Z');
    });
  });

  it('updates updated_at on direct SQL changes while preserving created_at', async () => {
    const original = new Date('2020-01-01T00:00:00.000Z');
    const [inserted] = await db('organizations').insert({
      name: 'Before update', created_at: original, updated_at: original,
    }).returning('*');
    const [updated] = await db('organizations').where({ id: inserted.id })
      .update({ name: 'After update', updated_at: original }).returning('*');
    expect(updated.name).toBe('After update');
    expect(updated.created_at).toEqual(original);
    expect(updated.updated_at.getTime()).toBeGreaterThan(original.getTime());
    expect(updated.updated_at.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('enforces case-insensitive user emails and protects organizations with users', async () => {
    const organizations = await db('organizations').insert([{ name: 'Users A' }, { name: 'Users B' }])
      .returning('id');
    const user = {
      organization_id: organizations[0].id, email: 'User@example.com', password_hash: 'test-only-hash',
      first_name: 'Test', last_name: 'User', role: 'dispatcher',
    };
    await db('users').insert(user);
    await expect(db('users').insert({ ...user, organization_id: organizations[1].id, email: 'user@example.com' }))
      .rejects.toMatchObject({ code: '23505' });
    await expect(db('organizations').where({ id: organizations[0].id }).delete())
      .rejects.toMatchObject({ code: '23001', constraint: 'users_organization_id_foreign' });
  });

  it('supports global and organization-owned carriers with a valid organization reference', async () => {
    const [organization] = await db('organizations').insert({ name: 'Carrier owner' }).returning('id');
    const carrier = { name: 'Road carrier', transport_mode: 'ROAD' };
    const [global] = await db('carriers').insert(carrier).returning('*');
    expect(global.organization_id).toBeNull();
    await db('carriers').insert({ ...carrier, organization_id: organization.id });
    await expect(db('carriers').insert({ ...carrier, organization_id: randomUUID() }))
      .rejects.toMatchObject({ code: '23503' });
  });

  it('allows nullable cities and scopes airport IATA uniqueness to ownership', async () => {
    const organizations = await db('organizations').insert([{ name: 'Locations A' }, { name: 'Locations B' }])
      .returning('id');
    const airport = {
      name: 'Test airport', type: 'AIRPORT', country_code: 'MD', latitude: 46.9, longitude: 28.9,
      iata_code: 'RMO',
    };
    const [global] = await db('locations').insert(airport).returning('*');
    expect(global.city).toBeNull();
    expect(global.organization_id).toBeNull();
    for (const organization of organizations) {
      await db('locations').insert({ ...airport, organization_id: organization.id });
    }
    await expect(db('locations').insert(airport)).rejects.toMatchObject({ code: '23505' });
    await expect(db('locations').insert({ ...airport, organization_id: organizations[0].id }))
      .rejects.toMatchObject({ code: '23505' });
    await expect(db('locations').insert({ ...airport, type: 'WAREHOUSE', iata_code: 'ABC' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'locations_iata_airport_only' });
    await db('locations').insert({ ...airport, type: 'WAREHOUSE', iata_code: null });
  });

  it('scopes shipment reference uniqueness to each organization', async () => {
    const first = await shipmentFixture();
    const second = await shipmentFixture();
    expect(first.shipment.status).toBe('DRAFT');
    expect(second.shipment.reference_number).toBe(first.shipment.reference_number);
    await expect(db('shipments').insert(first.shipmentData)).rejects.toMatchObject({ code: '23505' });
  });

  it('enforces leg sequence uniqueness and chronological dates while allowing unassigned carriers', async () => {
    const { legData } = await shipmentFixture();
    const [leg] = await db('shipment_legs').insert(legData).returning('*');
    expect(leg).toMatchObject({ status: 'PENDING', carrier_id: null, planned_departure_at: null });
    await expect(db('shipment_legs').insert(legData)).rejects.toMatchObject({ code: '23505' });
    await expect(db('shipment_legs').where({ id: leg.id }).update({
      planned_departure_at: '2026-11-14T12:00:00Z', planned_arrival_at: '2026-11-14T11:00:00Z',
    })).rejects.toMatchObject({ code: '23514', constraint: 'shipment_legs_planned_dates_check' });
  });

  it('binds events to legs of the same shipment and preserves referenced history', async () => {
    const first = await shipmentFixture();
    const second = await shipmentFixture();
    const [leg] = await db('shipment_legs').insert(first.legData).returning('id');
    const event = { shipment_id: first.shipment.id, shipment_leg_id: leg.id, event_type: 'LEG_CREATED' };
    const [inserted] = await db('shipment_events').insert(event).returning('*');
    expect(inserted).toMatchObject({ metadata: {}, created_by: null });
    await db('shipment_events').insert({ shipment_id: second.shipment.id, event_type: 'SHIPMENT_CREATED' });
    await expect(db('shipment_events').insert({ ...event, shipment_id: second.shipment.id }))
      .rejects.toMatchObject({ code: '23503', constraint: 'shipment_events_leg_shipment_foreign' });
    await expect(db('shipment_events').insert({ ...event, metadata: '[]' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'shipment_events_metadata_object' });
    await expect(db('shipment_legs').where({ id: leg.id }).delete())
      .rejects.toMatchObject({ code: '23001', constraint: 'shipment_events_leg_shipment_foreign' });
  });

  it('keeps tracking measurement time and rejects a leg from another shipment', async () => {
    const first = await shipmentFixture();
    const second = await shipmentFixture();
    const [leg] = await db('shipment_legs').insert(first.legData).returning('id');
    const position = {
      shipment_id: first.shipment.id, latitude: 47, longitude: 29, recorded_at: new Date('2020-01-01T00:00:00Z'),
    };
    const [row] = await db('tracking_positions').insert(position).returning('*');
    expect(row.recorded_at).toEqual(position.recorded_at);
    expect(row.created_at.getTime()).toBeGreaterThan(row.recorded_at.getTime());
    await db('tracking_positions').insert({ ...position, shipment_leg_id: leg.id });
    await expect(db('tracking_positions').insert({
      ...position, shipment_id: second.shipment.id, shipment_leg_id: leg.id,
    })).rejects.toMatchObject({ code: '23503', constraint: 'tracking_positions_leg_shipment_foreign' });
  });

  it('creates unread notifications with object payloads and deletes them with their user', async () => {
    const user = await userFixture();
    const notification = { user_id: user.id, type: 'SYSTEM_MESSAGE' };
    const [row] = await db('notifications').insert(notification).returning('*');
    expect(row).toMatchObject({ payload: {}, read_at: null, shipment_id: null });
    await expect(db('notifications').insert({ ...notification, payload: '[]' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'notifications_payload_object' });
    await db('notifications').where({ id: row.id }).update({ read_at: new Date() });
    await db('users').where({ id: user.id }).delete();
    expect(await db('notifications').where({ user_id: user.id })).toHaveLength(0);
  });

  it('groups unique token hashes into families and deletes tokens with their user', async () => {
    const user = await userFixture();
    const token = {
      user_id: user.id, family_id: randomUUID(), token_hash: 'a'.repeat(64),
      created_at: new Date('2020-01-01T00:00:00Z'), expires_at: new Date('2020-01-02T00:00:00Z'),
    };
    await db('refresh_tokens').insert(token);
    await db('refresh_tokens').insert({ ...token, token_hash: 'b'.repeat(64) });
    expect(await db('refresh_tokens').where({ family_id: token.family_id })).toHaveLength(2);
    await expect(db('refresh_tokens').insert(token)).rejects.toMatchObject({ code: '23505' });
    await expect(db('refresh_tokens').insert({ ...token, token_hash: 'c'.repeat(64), expires_at: token.created_at }))
      .rejects.toMatchObject({ code: '23514', constraint: 'refresh_tokens_expiration_check' });
    await db('users').where({ id: user.id }).delete();
    expect(await db('refresh_tokens').where({ user_id: user.id })).toHaveLength(0);
  });

  it('automatically updates timestamps on mutable tables', async () => {
    for (const table of ['users', 'carriers', 'locations', 'shipments', 'shipment_legs']) {
      const row = await db(table).first('id', 'created_at');
      const [updated] = await db(table).where({ id: row.id })
        .update({ updated_at: new Date('2000-01-01T00:00:00Z') }).returning('*');
      expect(updated.created_at).toEqual(row.created_at);
      expect(updated.updated_at.getTime()).toBeGreaterThanOrEqual(row.created_at.getTime());
    }
  });

  it('reverses and reapplies migrations in the isolated test schema', async () => {
    const [, reverted] = await db.migrate.rollback();
    expect(reverted).toEqual([...migrationNames].reverse());
    expect(await db.schema.hasTable('organizations')).toBe(false);
    const functions = await db('pg_proc').join('pg_namespace', 'pg_namespace.oid', 'pg_proc.pronamespace')
      .where({ nspname: schema, proname: 'organizations_set_updated_at' });
    expect(functions).toHaveLength(0);
    const [, applied] = await db.migrate.latest();
    expect(applied).toEqual(migrationNames);
    await db('organizations').insert({ name: 'After reapplying' });
  });
});
