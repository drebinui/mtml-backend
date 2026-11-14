import type { Knex } from 'knex';
import type { ListShipments, shipmentStatus } from './shipments.schema';
import type { z } from 'zod';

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

export async function findShipment(db: Knex, organizationId: string, id: string) {
  return db<Shipment>('shipments').where({ organization_id: organizationId, id }).first();
}

export async function listShipments(db: Knex, organizationId: string, filter: ListShipments) {
  const query = db<Shipment>('shipments').where({ organization_id: organizationId });
  if (filter.status) query.where({ status: filter.status });
  if (filter.referenceNumber) query.where({ reference_number: filter.referenceNumber });

  const rows = await query.clone().orderBy('created_at', 'desc').orderBy('id', 'desc')
    .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
  const [count] = await query.clone().count<{ total: string }[]>('* as total');
  return { rows, total: Number(count!.total) };
}
