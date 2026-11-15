import type { Knex } from 'knex';
import type { ListLocations, LocationType } from './locations.schema';

export interface Location {
  id: string;
  organization_id: string | null;
  name: string;
  type: LocationType;
  country_code: string;
  city: string | null;
  latitude: number;
  longitude: number;
  iata_code: string | null;
  created_at: Date;
  updated_at: Date;
}

export async function insertLocation(db: Knex, data: Omit<Location, 'id' | 'created_at' | 'updated_at'>) {
  const [location] = await db<Location>('locations').insert(data).returning('*');
  return location!;
}

export async function listLocations(db: Knex, organizationId: string | null, filter: ListLocations) {
  const query = db<Location>('locations');
  if (organizationId !== null) {
    query.where((builder) => builder.whereNull('organization_id').orWhere('organization_id', organizationId));
  }
  if (filter.type) query.where({ type: filter.type });
  if (filter.countryCode) query.where({ country_code: filter.countryCode });
  if (filter.city) query.whereRaw('lower(city) = lower(?)', [filter.city]);
  if (filter.iataCode) query.where({ iata_code: filter.iataCode });

  const rows = await query.clone().orderBy('created_at', 'desc').orderBy('id', 'desc')
    .limit(filter.pageSize).offset((filter.page - 1) * filter.pageSize);
  const [count] = await query.clone().count<{ total: string }[]>('* as total');
  return { rows, total: Number(count!.total) };
}
