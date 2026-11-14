# Shipments

All endpoints require `Authorization: Bearer <access token>` and return `Cache-Control: no-store`.
Organization and creator IDs come from the authenticated user. All roles, including admin,
are limited to their organization; foreign resources return the same 404 as missing resources.

| Method | Endpoint | Roles | Result |
| --- | --- | --- | --- |
| POST | `/api/v1/shipments` | admin, dispatcher | 201 with `{ data: { shipment } }` and a Location header |
| GET | `/api/v1/shipments` | admin, dispatcher, customer | 200 with `{ data: { shipments, pagination } }` |
| GET | `/api/v1/shipments/:id` | admin, dispatcher, customer | 200 with `{ data: { shipment } }` |

## Create

Send JSON; use actual location UUIDs in place of the placeholders:

```json
{
  "referenceNumber": "SHP-001",
  "originLocationId": "<existing location UUID>",
  "destinationLocationId": "<existing location UUID>",
  "description": "Road and air freight"
}
```

Locations must already exist and be shared (`organization_id` is null) or owned by the current
organization. Missing and foreign locations return 404. Rows are locked while checking ownership
to prevent changes before creation commits. Create and list points through `/api/v1/locations`
(see `LOCATIONS.md`).

Reference numbers are trimmed, contain 1–100 characters and are unique within the organization
(case-sensitive); duplicates return 409. Description is optional or null, trimmed when present,
and limited to 10,000 characters. Unknown fields are rejected with 400, including client-supplied
`organizationId`, `createdBy` and `status`. New shipments always have status `DRAFT`.

The shipment and its `SHIPMENT_CREATED` event are saved in one transaction. If either write fails,
both are rolled back. Responses use camelCase fields and UTC ISO timestamps. Shipment fields are
`id`, `organizationId`, `referenceNumber`, `originLocationId`, `destinationLocationId`, `status`,
`description`, `createdBy`, `createdAt` and `updatedAt`.

## List

Example: `GET /api/v1/shipments?page=1&pageSize=20&status=DRAFT&referenceNumber=SHP-001`.

`page` defaults to 1 (maximum 1,000,000); `pageSize` defaults to 20 (maximum 100).
Both must be positive integers. Status and exact, case-sensitive reference number are optional
filters. Supported statuses are `DRAFT`, `PLANNED`, `IN_PROGRESS`, `COMPLETED` and `CANCELLED`.
Unknown or repeated query parameters are rejected with 400.

Results are ordered by `createdAt DESC, id DESC`. Pagination includes `page`, `pageSize`, `total`
and `totalPages` (zero for an empty result). Rows and total are read from one repeatable-read
snapshot. Concurrent changes between separate page requests can still shift offset pagination.

This step does not add shipment updates, status transitions, legs, caching or events
over WebSocket. The OpenAPI contract is in `openapi.yaml`.
