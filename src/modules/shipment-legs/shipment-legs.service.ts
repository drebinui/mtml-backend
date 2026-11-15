import { organizationScope, type OrganizationActor } from '../auth/organization-access';
import type { Knex } from 'knex';
import { AppError } from '../../errors/app-error';
import { findShipment, lockLocations, lockShipment as lockParent, recordEvent, routeLegs } from '../shipments/shipments.repository';
import { assertValidRoute } from '../shipments/route-validation';
import { ignoreShipmentUpdate, type PublishShipmentUpdate } from '../shipments/shipment-updates';
import * as repository from './shipment-legs.repository';
import type { CreateLeg, CreateLegEvent, LegStatus, ListLegs, UpdateLeg } from './shipment-legs.schema';

const transitions: Record<LegStatus, readonly LegStatus[]> = {
  PENDING: ['READY', 'CANCELLED'],
  READY: ['IN_PROGRESS', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

function legDto(row: repository.ShipmentLeg) {
  return {
    id: row.id, shipmentId: row.shipment_id, sequence: row.sequence, transportMode: row.transport_mode,
    carrierId: row.carrier_id, originLocationId: row.origin_location_id, destinationLocationId: row.destination_location_id,
    status: row.status, plannedDepartureAt: row.planned_departure_at?.toISOString() ?? null,
    plannedArrivalAt: row.planned_arrival_at?.toISOString() ?? null,
    actualDepartureAt: row.actual_departure_at?.toISOString() ?? null,
    actualArrivalAt: row.actual_arrival_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString(),
  };
}

export class ShipmentLegsService {
  constructor(private readonly db: Knex, private readonly publish: PublishShipmentUpdate = ignoreShipmentUpdate) {}

  async create(actor: OrganizationActor, shipmentId: string, input: CreateLeg) {
    try {
      const result = await this.db.transaction(async (trx) => {
        const shipment = await lockParent(trx, organizationScope(actor), shipmentId);
        if (!shipment) throw new AppError('NOT_FOUND');
        if (shipment.status === 'COMPLETED' || shipment.status === 'CANCELLED') {
          throw new AppError('BUSINESS_RULE_VIOLATION');
        }
        const ids = [...new Set([input.originLocationId, input.destinationLocationId])];
        const locations = await lockLocations(trx, shipment.organization_id, ids);
        if (locations.length !== ids.length) throw new AppError('NOT_FOUND');

        if (input.carrierId) {
          const carrier = await repository.lockCarrier(trx, shipment.organization_id, input.carrierId);
          if (!carrier) throw new AppError('NOT_FOUND');
          if (carrier.transport_mode !== input.transportMode) throw new AppError('BUSINESS_RULE_VIOLATION');
        }
        const leg = await repository.insertLeg(trx, {
          shipment_id: shipmentId, sequence: input.sequence, transport_mode: input.transportMode,
          origin_location_id: input.originLocationId, destination_location_id: input.destinationLocationId,
          carrier_id: input.carrierId ?? null, planned_departure_at: input.plannedDepartureAt ?? null,
          planned_arrival_at: input.plannedArrivalAt ?? null,
        });
        if (shipment.status !== 'DRAFT') assertValidRoute(shipment, await routeLegs(trx, shipmentId));
        await repository.recordLegCreated(trx, leg, actor.id);
        return { leg: legDto(leg), organizationId: shipment.organization_id };
      });
      this.publish({ event: 'leg:updated', organizationId: result.organizationId, shipmentId, legId: result.leg.id });
      return result.leg;
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'shipment_legs_shipment_sequence_unique') {
        throw new AppError('CONFLICT');
      }
      throw error;
    }
  }

  async list(organizationId: string | null, shipmentId: string, filter: ListLegs) {
    return this.db.transaction(async (trx) => {
      if (!await findShipment(trx, organizationId, shipmentId)) throw new AppError('NOT_FOUND');
      const { rows, total } = await repository.listLegs(trx, shipmentId, filter);
      return { legs: rows.map(legDto), pagination: {
        page: filter.page, pageSize: filter.pageSize, total, totalPages: Math.ceil(total / filter.pageSize),
      } };
    }, { isolationLevel: 'repeatable read', readOnly: true });
  }

  async get(organizationId: string | null, id: string) {
    const leg = await repository.findLeg(this.db, organizationId, id);
    if (!leg) throw new AppError('NOT_FOUND');
    return legDto(leg);
  }

  async update(actor: OrganizationActor, id: string, input: UpdateLeg) {
    return (await this.change(actor, id, input)).leg;
  }

  async recordEvent(actor: OrganizationActor, id: string, input: CreateLegEvent) {
    const patch = input.eventType === 'LEG_STATUS_CHANGED'
      ? { status: input.metadata.status } : { carrierId: input.metadata.carrierId };
    const result = await this.change(actor, id, patch, { description: input.description ?? null, requireEvent: true });
    return result.events[0]!;
  }

  private async change(actor: OrganizationActor, id: string, input: UpdateLeg,
    options: { description?: string | null; requireEvent?: boolean } = {}) {
    try {
      const result = await this.db.transaction(async (trx) => {
        const found = await repository.findLeg(trx, organizationScope(actor), id);
        if (!found) throw new AppError('NOT_FOUND');
        // Lock parent before child so concurrent shipment and leg updates use the same order.
        const parent = await lockParent(trx, organizationScope(actor), found.shipment_id);
        const current = await repository.lockLeg(trx, found.shipment_id, id);
        if (!parent || !current) throw new AppError('NOT_FOUND');
        if (parent.status === 'COMPLETED' || parent.status === 'CANCELLED') {
          throw new AppError('BUSINESS_RULE_VIOLATION');
        }

        const data: repository.LegChanges = {
          sequence: input.sequence ?? current.sequence,
          transport_mode: input.transportMode ?? current.transport_mode,
          origin_location_id: input.originLocationId ?? current.origin_location_id,
          destination_location_id: input.destinationLocationId ?? current.destination_location_id,
          carrier_id: input.carrierId === undefined ? current.carrier_id : input.carrierId,
          planned_departure_at: input.plannedDepartureAt === undefined ? current.planned_departure_at : input.plannedDepartureAt,
          planned_arrival_at: input.plannedArrivalAt === undefined ? current.planned_arrival_at : input.plannedArrivalAt,
          actual_departure_at: input.actualDepartureAt === undefined ? current.actual_departure_at : input.actualDepartureAt,
          actual_arrival_at: input.actualArrivalAt === undefined ? current.actual_arrival_at : input.actualArrivalAt,
          status: input.status ?? current.status,
        };
        const statusChanged = data.status !== current.status;
        const carrierChanged = data.carrier_id !== current.carrier_id;
        if (statusChanged && !transitions[current.status].includes(data.status)) {
          throw new AppError('BUSINESS_RULE_VIOLATION');
        }
        if (options.requireEvent && !statusChanged && !carrierChanged) throw new AppError('BUSINESS_RULE_VIOLATION');
        if ((data.planned_departure_at && data.planned_arrival_at && data.planned_arrival_at < data.planned_departure_at)
          || (data.actual_departure_at && data.actual_arrival_at && data.actual_arrival_at < data.actual_departure_at)) {
          throw new AppError('BUSINESS_RULE_VIOLATION');
        }
        const ids = [...new Set([data.origin_location_id, data.destination_location_id])];
        const locations = await lockLocations(trx, parent.organization_id, ids);
        if (locations.length !== ids.length) throw new AppError('NOT_FOUND');
        if (data.carrier_id) {
          const carrier = await repository.lockCarrier(trx, parent.organization_id, data.carrier_id);
          if (!carrier) throw new AppError('NOT_FOUND');
          if (carrier.transport_mode !== data.transport_mode) throw new AppError('BUSINESS_RULE_VIOLATION');
        }
        const updated = await repository.updateLeg(trx, id, data);
        if (parent.status !== 'DRAFT') assertValidRoute(parent, await routeLegs(trx, parent.id));
        const events = [];
        if (statusChanged) {
          events.push(await recordEvent(trx, {
            shipment_id: updated.shipment_id, shipment_leg_id: id, created_by: actor.id,
            event_type: 'LEG_STATUS_CHANGED', description: options.description ?? null,
            metadata: { from: current.status, to: data.status },
          }));
        }
        if (carrierChanged) {
          events.push(await recordEvent(trx, {
            shipment_id: updated.shipment_id, shipment_leg_id: id, created_by: actor.id,
            event_type: 'CARRIER_ASSIGNED', description: options.description ?? null,
            metadata: { from: current.carrier_id, to: data.carrier_id },
          }));
        }
        return { leg: legDto(updated), events, organizationId: parent.organization_id };
      });
      const scope = { organizationId: result.organizationId, shipmentId: result.leg.shipmentId, legId: id };
      this.publish({ event: 'leg:updated', ...scope });
      if (result.events.some((event) => event.eventType === 'LEG_STATUS_CHANGED')) {
        this.publish({ event: 'leg:status_changed', ...scope });
      }
      return result;
    } catch (error) {
      const failure = error as { code?: string; constraint?: string } | null;
      if (failure?.code === '23505' && failure.constraint === 'shipment_legs_shipment_sequence_unique') {
        throw new AppError('CONFLICT');
      }
      throw error;
    }
  }
}
