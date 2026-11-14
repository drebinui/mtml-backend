import type { Knex } from 'knex';
import type { Carrier } from '../carriers/carriers.repository';
import type { TransportMode } from '../carriers/carriers.schema';
import type { LegStatus, ListLegs } from './shipment-legs.schema';

export interface ShipmentLeg {
  id: string;
  shipment_id: string;
  sequence: number;
  transport_mode: TransportMode;
  carrier_id: string | null;
  origin_location_id: string;
  destination_location_id: string;
  status: LegStatus;
  planned_departure_at: Date | null;
  planned_arrival_at: Date | null;
  actual_departure_at: Date | null;
  actual_arrival_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export async function lockShipment(trx: Knex.Transaction, organizationId: string, id: string) {
  return trx('shipments').where({ organization_id: organizationId, id }).forShare().first('id', 'status');
}

export async function lockCarrier(trx: Knex.Transaction, organizationId: string, id: string) {
  return trx<Carrier>('carriers').where({ id })
    .where((query) => query.whereNull('organization_id').orWhere('organization_id', organizationId))
    .forShare().first('id', 'transport_mode');
}

type NewLeg = Omit<ShipmentLeg, 'id' | 'status' | 'actual_departure_at' | 'actual_arrival_at' | 'created_at' | 'updated_at'>;

export async function insertLeg(db: Knex, data: NewLeg): Promise<ShipmentLeg> {
  const [leg] = await db<ShipmentLeg>('shipment_legs').insert({ ...data, status: 'PENDING' }).returning('*');
  return leg!;
}

export async function recordLegCreated(db: Knex, leg: ShipmentLeg, userId: string): Promise<void> {
  await db('shipment_events').insert({
    shipment_id: leg.shipment_id, shipment_leg_id: leg.id, created_by: userId, event_type: 'LEG_CREATED',
  });
}

export async function listLegs(db: Knex, shipmentId: string, filter: ListLegs) {
  const query = db<ShipmentLeg>('shipment_legs').where({ shipment_id: shipmentId });
  if (filter.status) query.where({ status: filter.status });
  if (filter.transportMode) query.where({ transport_mode: filter.transportMode });
  const rows = await query.clone().orderBy('sequence').limit(filter.pageSize)
    .offset((filter.page - 1) * filter.pageSize);
  const [count] = await query.clone().count<{ total: string }[]>('* as total');
  return { rows, total: Number(count!.total) };
}

export async function findLeg(db: Knex, organizationId: string, id: string) {
  return db<ShipmentLeg>('shipment_legs').select('shipment_legs.*')
    .join('shipments', 'shipments.id', 'shipment_legs.shipment_id')
    .where('shipments.organization_id', organizationId).where('shipment_legs.id', id).first();
}

export async function lockLeg(trx: Knex.Transaction, shipmentId: string, id: string) {
  return trx<ShipmentLeg>('shipment_legs').where({ shipment_id: shipmentId, id }).forUpdate().first();
}

export type LegChanges = Omit<ShipmentLeg, 'id' | 'shipment_id' | 'created_at' | 'updated_at'>;

export async function updateLeg(db: Knex, id: string, changes: LegChanges): Promise<ShipmentLeg> {
  const [leg] = await db<ShipmentLeg>('shipment_legs').where({ id }).update(changes).returning('*');
  return leg!;
}
