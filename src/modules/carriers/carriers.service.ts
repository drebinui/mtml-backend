import type { Knex } from 'knex';
import * as repository from './carriers.repository';
import type { CreateCarrier, ListCarriers } from './carriers.schema';

function carrierDto(row: repository.Carrier) {
  return {
    id: row.id, organizationId: row.organization_id, name: row.name, transportMode: row.transport_mode,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class CarriersService {
  constructor(private readonly db: Knex) {}

  async create(organizationId: string, input: CreateCarrier) {
    const carrier = await repository.insertCarrier(this.db, {
      organization_id: organizationId, name: input.name, transport_mode: input.transportMode,
    });
    return carrierDto(carrier);
  }

  async list(organizationId: string, filter: ListCarriers) {
    return this.db.transaction(async (trx) => {
      const { rows, total } = await repository.listCarriers(trx, organizationId, filter);
      return { carriers: rows.map(carrierDto), pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  }
}
