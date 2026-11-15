import { AppError } from '../../errors/app-error';

export interface RouteLeg {
  origin_location_id: string;
  destination_location_id: string;
  planned_departure_at: Date | null;
  planned_arrival_at: Date | null;
}

export function assertValidRoute(shipment: {
  origin_location_id: string; destination_location_id: string;
}, legs: RouteLeg[]): void {
  if (!legs.length) throw new AppError('BUSINESS_RULE_VIOLATION');

  let destination = shipment.origin_location_id;
  let latestTime: Date | null = null;
  for (const leg of legs) {
    if (leg.origin_location_id !== destination) throw new AppError('BUSINESS_RULE_VIOLATION');
    for (const time of [leg.planned_departure_at, leg.planned_arrival_at]) {
      if (time && latestTime && time < latestTime) throw new AppError('BUSINESS_RULE_VIOLATION');
      if (time) latestTime = time;
    }
    destination = leg.destination_location_id;
  }
  if (destination !== shipment.destination_location_id) throw new AppError('BUSINESS_RULE_VIOLATION');
}
