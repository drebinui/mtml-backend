import type { Knex } from 'knex';
import type { ListCarriers, TransportMode } from './carriers.schema';

export interface Carrier {
  id: string;
  organization_id: string | null;
  name: string;
  transport_mode: TransportMode;
  created_at: Date;
  updated_at: Date;
}

export async function insertCarrier(db: Knex, data: Omit<Carrier, 'id' | 'created_at' | 'updated_at'>) {
  const [carrier] = await db<Carrier>('carriers').insert(data).returning('*');
  return carrier!;
}

export async function listCarriers(db: Knex, organizationId: string | null, filter: ListCarriers) {
  const query = db<Carrier>('carriers');
  if (organizationId !== null) {
    query.where((builder) => builder.whereNull('organization_id').orWhere('organization_id', organizationId));
  }
  if (filter.transportMode) query.where({ transport_mode: filter.transportMode });

  const rows = await query.clone().orderBy('created_at', 'desc').orderBy('id', 'desc')
    .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
  const [count] = await query.clone().count<{ total: string }[]>('* as total');
  return { rows, total: Number(count!.total) };
}
