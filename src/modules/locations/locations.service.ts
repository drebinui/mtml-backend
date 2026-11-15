import type { Knex } from 'knex';
import { AppError } from '../../errors/app-error';
import * as repository from './locations.repository';
import type { CreateLocation, ListLocations } from './locations.schema';
import { locationListResultSchema } from './locations.schema';
import type { ReferenceCache } from '../../cache/reference-cache';

function locationDto(row: repository.Location) {
  return {
    id: row.id, organizationId: row.organization_id, name: row.name, type: row.type,
    countryCode: row.country_code, city: row.city, latitude: row.latitude, longitude: row.longitude,
    iataCode: row.iata_code, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class LocationsService {
  constructor(private readonly db: Knex, private readonly cache?: ReferenceCache) {}

  async create(organizationId: string, input: CreateLocation) {
    try {
      const location = await repository.insertLocation(this.db, {
        organization_id: organizationId, name: input.name, type: input.type,
        country_code: input.countryCode, city: input.city ?? null,
        latitude: input.latitude, longitude: input.longitude, iata_code: input.iataCode ?? null,
      });
      await this.cache?.invalidate('locations', organizationId);
      return locationDto(location);
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'locations_organization_iata_unique') {
        throw new AppError('CONFLICT');
      }
      if (failure?.code === '23503') throw new AppError('NOT_FOUND');
      throw error;
    }
  }

  async list(organizationId: string | null, filter: ListLocations) {
    const load = () => this.db.transaction(async (trx) => {
      const { rows, total } = await repository.listLocations(trx, organizationId, filter);
      return { locations: rows.map(locationDto), pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
    return this.cache && organizationId !== null ? this.cache.remember({ resource: 'locations', organizationId, filter,
      schema: locationListResultSchema.refine((result) => result.locations.every((location) =>
        location.organizationId === null || location.organizationId === organizationId)), load }) : load();
  }
}
