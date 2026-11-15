import type { Knex } from 'knex';
import * as repository from './carriers.repository';
import type { CreateCarrier, ListCarriers } from './carriers.schema';
import { carrierListResultSchema } from './carriers.schema';
import type { ReferenceCache } from '../../cache/reference-cache';
import { AppError } from '../../errors/app-error';

function carrierDto(row: repository.Carrier) {
  return {
    id: row.id, organizationId: row.organization_id, name: row.name, transportMode: row.transport_mode,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class CarriersService {
  constructor(private readonly db: Knex, private readonly cache?: ReferenceCache) {}

  async create(organizationId: string, input: CreateCarrier) {
    let carrier: repository.Carrier;
    try {
      carrier = await repository.insertCarrier(this.db, {
        organization_id: organizationId, name: input.name, transport_mode: input.transportMode,
      });
    } catch (error) {
      if ((error as { code?: string } | null)?.code === '23503') throw new AppError('NOT_FOUND');
      throw error;
    }
    await this.cache?.invalidate('carriers', organizationId);
    return carrierDto(carrier);
  }

  async list(organizationId: string | null, filter: ListCarriers) {
    const load = () => this.db.transaction(async (trx) => {
      const { rows, total } = await repository.listCarriers(trx, organizationId, filter);
      return { carriers: rows.map(carrierDto), pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
    return this.cache && organizationId !== null ? this.cache.remember({ resource: 'carriers', organizationId, filter,
      schema: carrierListResultSchema.refine((result) => result.carriers.every((carrier) =>
        carrier.organizationId === null || carrier.organizationId === organizationId)), load }) : load();
  }
}
