export type ShipmentUpdate = {
  organizationId: string;
  shipmentId: string;
} & (
  | { event: 'shipment:updated' | 'shipment:status_changed' }
  | { event: 'leg:updated' | 'leg:status_changed'; legId: string }
);

// Implementations must isolate delivery failures from already committed mutations.
export type PublishShipmentUpdate = (update: ShipmentUpdate) => void;
export const ignoreShipmentUpdate: PublishShipmentUpdate = () => {};
