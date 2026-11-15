import { organizationScope, type OrganizationActor } from '../auth/organization-access';
import type { Knex } from 'knex';
import { AppError } from '../../errors/app-error';
import * as repository from './shipments.repository';
import type { CreateShipment, ListEvents, ListShipments, UpdateShipment } from './shipments.schema';
import { assertValidRoute } from './route-validation';
import { ignoreShipmentUpdate, type PublishShipmentUpdate } from './shipment-updates';

const transitions: Record<repository.Shipment['status'], readonly repository.Shipment['status'][]> = {
  DRAFT: ['PLANNED', 'CANCELLED'],
  PLANNED: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

function shipmentDto(row: repository.Shipment) {
  return {
    id: row.id, organizationId: row.organization_id, referenceNumber: row.reference_number,
    originLocationId: row.origin_location_id, destinationLocationId: row.destination_location_id,
    status: row.status, description: row.description, createdBy: row.created_by,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class ShipmentsService {
  constructor(private readonly db: Knex, private readonly publish: PublishShipmentUpdate = ignoreShipmentUpdate) {}

  async create(actor: OrganizationActor, input: CreateShipment) {
    try {
      const result = await this.db.transaction(async (trx) => {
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
      this.publish({ event: 'shipment:updated', organizationId: actor.organizationId, shipmentId: result.id });
      return result;
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'shipments_organization_reference_unique') {
        throw new AppError('CONFLICT');
      }
      if (failure?.code === '23503') throw new AppError('NOT_FOUND');
      throw error;
    }
  }

  async get(organizationId: string | null, id: string) {
    const shipment = await repository.findShipment(this.db, organizationId, id);
    if (!shipment) throw new AppError('NOT_FOUND');
    return shipmentDto(shipment);
  }

  async update(actor: OrganizationActor, id: string, input: UpdateShipment) {
    try {
      const result = await this.db.transaction(async (trx) => {
        const current = await repository.lockShipment(trx, organizationScope(actor), id);
        if (!current) throw new AppError('NOT_FOUND');
        const data = {
          reference_number: input.referenceNumber ?? current.reference_number,
          origin_location_id: input.originLocationId ?? current.origin_location_id,
          destination_location_id: input.destinationLocationId ?? current.destination_location_id,
          description: input.description === undefined ? current.description : input.description,
          status: input.status ?? current.status,
        };
        if (data.status !== current.status) {
          if (!transitions[current.status].includes(data.status)) throw new AppError('BUSINESS_RULE_VIOLATION');
          if (data.status === 'COMPLETED') {
            const legs = (await repository.legStatuses(trx, id)).filter((leg) => leg.status !== 'CANCELLED');
            if (!legs.length || legs.some((leg) => leg.status !== 'COMPLETED')) {
              throw new AppError('BUSINESS_RULE_VIOLATION');
            }
          }
        }
        const ids = [...new Set([data.origin_location_id, data.destination_location_id])];
        const locations = await repository.lockLocations(trx, current.organization_id, ids);
        if (locations.length !== ids.length) throw new AppError('NOT_FOUND');
        if (data.status !== 'DRAFT' && data.status !== 'CANCELLED') {
          assertValidRoute(data, await repository.routeLegs(trx, id));
        }
        const updated = await repository.updateShipment(trx, id, data);
        if (data.status !== current.status) {
          await repository.recordEvent(trx, {
            shipment_id: id, created_by: actor.id, event_type: 'SHIPMENT_STATUS_CHANGED',
            metadata: { from: current.status, to: data.status },
          });
        }
        return { shipment: shipmentDto(updated), statusChanged: data.status !== current.status };
      });
      this.publish({ event: 'shipment:updated', organizationId: result.shipment.organizationId, shipmentId: id });
      if (result.statusChanged) {
        this.publish({ event: 'shipment:status_changed', organizationId: result.shipment.organizationId, shipmentId: id });
      }
      return result.shipment;
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'shipments_organization_reference_unique') {
        throw new AppError('CONFLICT');
      }
      throw error;
    }
  }

  async list(organizationId: string | null, filter: ListShipments) {
    return this.db.transaction(async (trx) => {
      const { rows, total } = await repository.listShipments(trx, organizationId, filter);
      return { shipments: rows.map(shipmentDto), pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  }

  async events(organizationId: string | null, id: string, filter: ListEvents) {
    return this.db.transaction(async (trx) => {
      if (!await repository.findShipment(trx, organizationId, id)) throw new AppError('NOT_FOUND');
      const { rows, total } = await repository.listEvents(trx, id, filter);
      return { events: rows, pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  }
}
