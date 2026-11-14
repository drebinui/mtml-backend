import type { Knex } from 'knex';
import { AppError } from '../../errors/app-error';
import * as repository from './shipments.repository';
import type { CreateShipment, ListShipments } from './shipments.schema';

function shipmentDto(row: repository.Shipment) {
  return {
    id: row.id, organizationId: row.organization_id, referenceNumber: row.reference_number,
    originLocationId: row.origin_location_id, destinationLocationId: row.destination_location_id,
    status: row.status, description: row.description, createdBy: row.created_by,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class ShipmentsService {
  constructor(private readonly db: Knex) {}

  async create(actor: { id: string; organizationId: string }, input: CreateShipment) {
    try {
      return await this.db.transaction(async (trx) => {
        const ids = [...new Set([input.originLocationId, input.destinationLocationId])];
        const locations = await repository.lockLocations(trx, actor.organizationId, ids);
        if (locations.length !== ids.length) throw new AppError('NOT_FOUND');

        const shipment = await repository.insertShipment(trx, {
          organization_id: actor.organizationId, created_by: actor.id,
          reference_number: input.referenceNumber, origin_location_id: input.originLocationId,
          destination_location_id: input.destinationLocationId, description: input.description ?? null,
        });
        await repository.recordShipmentCreated(trx, shipment.id, actor.id);
        return shipmentDto(shipment);
      });
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'shipments_organization_reference_unique') {
        throw new AppError('CONFLICT');
      }
      throw error;
    }
  }

  async get(organizationId: string, id: string) {
    const shipment = await repository.findShipment(this.db, organizationId, id);
    if (!shipment) throw new AppError('NOT_FOUND');
    return shipmentDto(shipment);
  }

  async list(organizationId: string, filter: ListShipments) {
    return this.db.transaction(async (trx) => {
      const { rows, total } = await repository.listShipments(trx, organizationId, filter);
      return { shipments: rows.map(shipmentDto), pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  }
}
