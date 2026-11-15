import { describe, expect, it } from 'vitest';
import { assertValidRoute, type RouteLeg } from '../../src/modules/shipments/route-validation';

const shipment = { origin_location_id: 'A', destination_location_id: 'C' };
function leg(origin: string, destination: string, departure: string | null = null, arrival: string | null = null): RouteLeg {
  return { origin_location_id: origin, destination_location_id: destination,
    planned_departure_at: departure ? new Date(departure) : null,
    planned_arrival_at: arrival ? new Date(arrival) : null };
}

describe('shipment route validation', () => {
  it('accepts one leg or a connected route without planned dates', () => {
    expect(() => assertValidRoute(shipment, [leg('A', 'C')])).not.toThrow();
    expect(() => assertValidRoute(shipment, [leg('A', 'B'), leg('B', 'C')])).not.toThrow();
  });

  it('accepts equal boundaries and compares instants across time zones', () => {
    expect(() => assertValidRoute(shipment, [
      leg('A', 'B', '2026-12-01T10:00:00+02:00', '2026-12-01T10:00:00Z'),
      leg('B', 'C', '2026-12-01T12:00:00+02:00', '2026-12-01T12:30:00Z'),
    ])).not.toThrow();
  });

  it.each([
    [], [leg('X', 'C')], [leg('A', 'X')], [leg('A', 'B'), leg('X', 'C')],
    [leg('A', 'C', '2026-12-01T12:00:00Z', '2026-12-01T10:00:00Z')],
    [leg('A', 'B', null, '2026-12-01T12:00:00Z'), leg('B', 'C', '2026-12-01T13:00:00+02:00')],
    [leg('A', 'B', '2026-12-01T12:00:00Z'), leg('B', 'C', null, '2026-12-01T11:00:00Z')],
    [leg('A', 'B', null, '2026-12-01T12:00:00Z'), leg('B', 'B'), leg('B', 'C', '2026-12-01T11:00:00Z')],
  ])('rejects an incomplete, disconnected or chronologically invalid route (%j)', (...legs) => {
    expect(() => assertValidRoute(shipment, legs)).toThrow(expect.objectContaining({ code: 'BUSINESS_RULE_VIOLATION' }));
  });
});
