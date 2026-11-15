import type { Knex } from 'knex';
import type { eventType, ListEvents, ListShipments, shipmentStatus } from './shipments.schema';
import type { z } from 'zod';
import type { RouteLeg } from './route-validation';

export interface Shipment {
  id: string;
  organization_id: string;
  reference_number: string;
  origin_location_id: string;
  destination_location_id: string;
  status: z.infer<typeof shipmentStatus>;
  description: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
}

const eventColumns = [
  'id', 'shipment_id as shipmentId', 'shipment_leg_id as shipmentLegId', 'event_type as eventType',
  'description', 'metadata', 'created_by as createdBy', 'created_at as createdAt',
];

export interface ShipmentEvent {
  id: string;
  shipmentId: string;
  shipmentLegId: string | null;
  eventType: z.infer<typeof eventType>;
  description: string | null;
  metadata: Record<string, unknown>;
  createdBy: string | null;
  createdAt: Date;
}

export async function recordEvent(db: Knex, input: {
  shipment_id: string;
  shipment_leg_id?: string;
  event_type: ShipmentEvent['eventType'];
  created_by: string;
  description?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<ShipmentEvent> {
  const [event] = await db('shipment_events').insert(input).returning<ShipmentEvent[]>(eventColumns);
  return event!;
}

export async function lockLocations(trx: Knex.Transaction, organizationId: string, ids: string[]) {
  return trx('locations').select('id').whereIn('id', ids)
    .where((query) => query.whereNull('organization_id').orWhere('organization_id', organizationId))
    .orderBy('id').forShare();
}

export async function insertShipment(db: Knex, data: Pick<Shipment,
  'organization_id' | 'reference_number' | 'origin_location_id' | 'destination_location_id' | 'description' | 'created_by'
>): Promise<Shipment> {
  const [shipment] = await db<Shipment>('shipments').insert({ ...data, status: 'DRAFT' }).returning('*');
  return shipment!;
}

export async function recordShipmentCreated(db: Knex, shipmentId: string, userId: string): Promise<void> {
  await db('shipment_events').insert({
    shipment_id: shipmentId, created_by: userId, event_type: 'SHIPMENT_CREATED',
  });
}

export async function findShipment(db: Knex, organizationId: string | null, id: string) {
  const query = db<Shipment>('shipments').where({ id });
  if (organizationId !== null) query.where({ organization_id: organizationId });
  return query.first();
}

export async function lockShipment(trx: Knex.Transaction, organizationId: string | null, id: string) {
  const query = trx<Shipment>('shipments').where({ id });
  if (organizationId !== null) query.where({ organization_id: organizationId });
  return query.forUpdate().first();
}

export async function updateShipment(db: Knex, id: string, data: Pick<Shipment,
  'reference_number' | 'origin_location_id' | 'destination_location_id' | 'description' | 'status'
>): Promise<Shipment> {
  const [row] = await db<Shipment>('shipments').where({ id }).update(data).returning('*');
  return row!;
}

export async function legStatuses(db: Knex, shipmentId: string) {
  return db('shipment_legs').where({ shipment_id: shipmentId }).select<{ status: string }[]>('status');
}

export async function routeLegs(db: Knex, shipmentId: string): Promise<RouteLeg[]> {
  return db('shipment_legs').where({ shipment_id: shipmentId }).whereNot('status', 'CANCELLED')
    .orderBy('sequence').select<RouteLeg[]>(
      'origin_location_id', 'destination_location_id', 'planned_departure_at', 'planned_arrival_at',
    );
}

export async function listShipments(db: Knex, organizationId: string | null, filter: ListShipments) {
  const query = db<Shipment>('shipments');
  if (organizationId !== null) query.where({ organization_id: organizationId });
  if (filter.status) query.where({ status: filter.status });
  if (filter.referenceNumber) query.where({ reference_number: filter.referenceNumber });

  const rows = await query.clone().orderBy('created_at', 'desc').orderBy('id', 'desc')
    .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
  const [count] = await query.clone().count<{ total: string }[]>('* as total');
  return { rows, total: Number(count!.total) };
}

export async function listEvents(db: Knex, shipmentId: string, filter: ListEvents) {
  const query = db('shipment_events').where({ shipment_id: shipmentId });
  if (filter.eventType) query.where({ event_type: filter.eventType });
  if (filter.shipmentLegId) query.where({ shipment_leg_id: filter.shipmentLegId });
  const rows = await query.clone().select<ShipmentEvent[]>(eventColumns).orderBy('created_at').orderBy('id')
    .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
  const [count] = await query.clone().count<{ total: string }[]>('* as total');
  return { rows, total: Number(count!.total) };
}
