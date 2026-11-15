# Shipments

All endpoints require `Authorization: Bearer <access token>` and return `Cache-Control: no-store`.
Creator IDs come from the authenticated user. Company roles, including `admin`, are limited
to their organization; foreign resources return the same 404 as missing resources. `super_admin`
can access every company and select an organization when creating or listing shipments.

| Method | Endpoint | Roles | Result |
| --- | --- | --- | --- |
| POST | `/api/v1/shipments` | super_admin, admin, dispatcher | 201 with `{ data: { shipment } }` and a Location header |
| GET | `/api/v1/shipments` | all authenticated roles | 200 with `{ data: { shipments, pagination } }` |
| GET | `/api/v1/shipments/:id` | all authenticated roles | 200 with `{ data: { shipment } }` |
| PATCH | `/api/v1/shipments/:id` | super_admin, admin, dispatcher | 200 with `{ data: { shipment } }` |
| GET | `/api/v1/shipments/:id/events` | all authenticated roles | 200 with `{ data: { events, pagination } }` |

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
`createdBy` and `status`. Only `super_admin` may supply `organizationId` on creation. New shipments always have status `DRAFT`.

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

## Update and history

PATCH accepts any non-empty subset of `referenceNumber`, `originLocationId`,
`destinationLocationId`, `description` and `status`. Omitted fields are preserved; `description: null`
clears it. The same location ownership and reference uniqueness checks apply as on creation.
Organization, creator, IDs and timestamps cannot be assigned by the client.

Status transitions are `DRAFT → PLANNED → IN_PROGRESS → COMPLETED`. Cancellation is allowed
from DRAFT, PLANNED or IN_PROGRESS. COMPLETED and CANCELLED cannot transition to another status.
Skipping or reversing transitions returns 422. Repeating the current status in PATCH succeeds
without creating a duplicate event. Shipment metadata remains editable after completion/cancellation,
subject to the route rules below.

Completion requires at least one non-cancelled leg, with every non-cancelled leg COMPLETED.
Status changes append `SHIPMENT_STATUS_CHANGED` with `{ from, to }` metadata in the same
transaction as the update. Parent-row locking serializes completion against leg mutations.
Shipment status is changed explicitly; it is not recalculated automatically from leg statuses.
Cancelling the shipment does not automatically change its leg statuses.

### Route planning

The route can be assembled gradually in DRAFT. Moving to PLANNED requires at least one
non-cancelled leg. Active legs are ordered by numeric sequence (gaps remain allowed):

- The first origin must equal the shipment origin.
- Each leg must start at the preceding leg's destination.
- The final destination must equal the shipment destination.
- Known planned times must not move backwards along the route. A later departure cannot
  precede an earlier arrival; equality is allowed. UTC instants are compared across offsets.

Cancelled legs are excluded. Missing planned dates remain allowed, but do not reset the last
known time: unknown dates on intervening legs cannot hide contradictory known timestamps.
These checks do not compare actual dates across legs or require a gap-free sequence.

Route validation also runs for shipment updates in PLANNED, IN_PROGRESS and COMPLETED and for
leg creation/updates in PLANNED or IN_PROGRESS. PATCH and command events use the same rules,
including cancellation of a leg. Invalid changes return `422 BUSINESS_RULE_VIOLATION` and roll
back all writes and events. Cancelling a shipment remains possible even with an invalid route.

Planning and all leg mutations acquire the same exclusive parent-row lock, so concurrent
requests cannot validate incompatible route versions and commit them together. No migration
is required; route validation belongs to the service layer.

History is ordered by `createdAt ASC, id ASC`. Optional query parameters are `page`, `pageSize`,
`eventType` and `shipmentLegId`; pagination limits match the shipment list. Existing event types
are `SHIPMENT_CREATED`, `SHIPMENT_STATUS_CHANGED`, `LEG_CREATED`, `LEG_STATUS_CHANGED` and
`CARRIER_ASSIGNED`. A foreign leg filter never exposes events from another shipment.
Missing and foreign parent shipments return 404; an existing parent without events returns 200.

Events contain `id`, `shipmentId`, nullable `shipmentLegId`, `eventType`, nullable `description`,
`metadata`, nullable `createdBy` and `createdAt`. History is append-only and records lifecycle
and carrier changes, not every metadata edit.

Create and list transportation legs through `/api/v1/shipments/:shipmentId/legs`
(see `SHIPMENT-LEGS.md`). Caching and WebSocket events are not implemented yet.
The OpenAPI contract is in `openapi.yaml`.

## Global administrator exception

The tenant rules above apply to `admin`, `dispatcher` and `customer`. `super_admin` can
access resources across organizations. Collection reads/creation for shipments, carriers and
locations support explicit organization selection for that role. Shipment/leg references
must still be shared or belong to the shipment owner. See `USERS.md` for the full policy.
