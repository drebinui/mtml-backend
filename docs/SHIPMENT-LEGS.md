# Shipment legs

Both endpoints require `Authorization: Bearer <access token>` and return `Cache-Control: no-store`.

| Method | Endpoint | Roles | Result |
| --- | --- | --- | --- |
| POST | `/api/v1/shipments/:shipmentId/legs` | super_admin, admin, dispatcher | 201 with `{ data: { leg } }` |
| GET | `/api/v1/shipments/:shipmentId/legs` | all authenticated roles | 200 with `{ data: { legs, pagination } }` |
| GET | `/api/v1/legs/:id` | all authenticated roles | 200 with `{ data: { leg } }` |
| PATCH | `/api/v1/legs/:id` | super_admin, admin, dispatcher | 200 with `{ data: { leg } }` |
| POST | `/api/v1/legs/:id/events` | super_admin, admin, dispatcher | 201 with `{ data: { event } }` |

Missing and foreign shipments return the same 404 for company-scoped roles, including `admin`.
`super_admin` may access shipments across organizations. An existing
shipment without legs returns an empty list with status 200.

## Create

Replace the UUID placeholders with actual location and carrier IDs:

```json
{
  "sequence": 1,
  "transportMode": "ROAD",
  "originLocationId": "<origin location UUID>",
  "destinationLocationId": "<destination location UUID>",
  "carrierId": "<carrier UUID>",
  "plannedDepartureAt": "2026-12-01T08:00:00Z",
  "plannedArrivalAt": "2026-12-01T12:00:00Z"
}
```

Required fields are `sequence`, `transportMode`, `originLocationId` and `destinationLocationId`.
Sequence must be an integer from 1 to 2,147,483,647, unique within the shipment. Gaps are allowed;
numbers are supplied explicitly and are not automatically reordered. Duplicates return 409,
including concurrent requests. Transport mode is `ROAD` or `AIR`.

Carrier and planned dates may be omitted or null. Locations and carriers must be shared or owned
by the shipment's organization; unavailable resources return 404. A carrier's transport mode
must match the leg, otherwise the response is `422 BUSINESS_RULE_VIOLATION`. Ownership and
carrier mode are protected by row locks until the transaction commits.

Dates must be ISO 8601 timestamps with `Z` or a timezone offset. When both are supplied, arrival
must be at or after departure, comparing instants across time zones. One planned date may be
known without the other. Responses normalize timestamps to UTC with millisecond precision.

New legs always have status `PENDING`; actual departure and arrival are null. Unknown fields,
including `status`, `actualDepartureAt`, `actualArrivalAt`, `shipmentId` and `organizationId`,
return 400. The parent shipment comes from the URL, and the current user from authentication.
The leg and its linked `LEG_CREATED` event are saved atomically; failure rolls back both.

## List

Example: `GET /api/v1/shipments/:shipmentId/legs?page=1&pageSize=20&status=PENDING&transportMode=ROAD`.

Legs are ordered by numeric sequence ascending. Page defaults to 1 (maximum 1,000,000), page size
to 20 (maximum 100); both must be positive integers. Optional filters are `transportMode` and
`status` (`PENDING`, `READY`, `IN_PROGRESS`, `COMPLETED`, `CANCELLED`). Unknown and repeated query
parameters return 400. Pagination contains `page`, `pageSize`, `total` and `totalPages`.
Parent authorization, rows and total are read from one repeatable-read snapshot.

Leg fields are `id`, `shipmentId`, `sequence`, `transportMode`, `carrierId`, `originLocationId`,
`destinationLocationId`, `status`, `plannedDepartureAt`, `plannedArrivalAt`, `actualDepartureAt`,
`actualArrivalAt`, `createdAt` and `updatedAt`.

## Details and update

Leg details and PATCH authorize access through the parent shipment. Missing and foreign legs
return the same 404. PATCH accepts a non-empty subset of the creation fields plus
`actualDepartureAt`, `actualArrivalAt` and `status`. Omitted fields are preserved; nullable fields can be
cleared explicitly with null. The parent shipment, organization, IDs and timestamps are immutable.
Status transitions are `PENDING → READY → IN_PROGRESS → COMPLETED`. Cancellation is allowed
from PENDING, READY or IN_PROGRESS. COMPLETED and CANCELLED cannot transition to another status.
Invalid transitions return 422. Repeating the current status in PATCH does not add an event.
Adding or modifying legs of a COMPLETED or CANCELLED shipment returns 422.

Validation applies to the merged state: changing only transport mode still checks the existing
carrier, and changing one date still checks its stored counterpart. Invalid combined date order
or carrier-mode mismatch returns 422. Parent and child are locked in that order to serialize
concurrent updates. Duplicate sequence numbers return 409.

Changing or clearing a carrier appends `CARRIER_ASSIGNED` with server-generated metadata
`{ "from": "<old carrier UUID or null>", "to": "<new carrier UUID or null>" }`. The leg update
and event insert are atomic. Status changes append `LEG_STATUS_CHANGED` with `{ from, to }`
metadata in the same transaction. A PATCH changing both status and carrier writes both events;
if either insert fails, everything rolls back. Other metadata edits do not generate lifecycle events.
Actual times are supplied explicitly and are not inferred from a status change. In DRAFT, the
route may be incomplete. Once PLANNED or IN_PROGRESS, every leg insertion, update or command
must preserve the full non-cancelled route's endpoints, connectivity and known planned-time
order (see `SHIPMENTS.md`). Validation runs inside the transaction; failure returns 422 and
rolls back the leg and its events. Leg creation also locks the parent exclusively to serialize
competing route changes. Actual chronology between different legs is not checked.

## Record a command event

POST `/api/v1/legs/:id/events` changes the leg through the same validation and transaction logic
as PATCH. It cannot forge creation history or append arbitrary events. Supported payloads:

```json
{
  "eventType": "LEG_STATUS_CHANGED",
  "metadata": { "status": "READY" },
  "description": "Prepared for departure"
}
```

```json
{
  "eventType": "CARRIER_ASSIGNED",
  "metadata": { "carrierId": "<carrier UUID>" }
}
```

Carrier ID may be null to clear an assignment. Description is optional or null; if supplied,
it is trimmed and must contain 1–2000 characters. Server-generated event metadata records
the actual `{ from, to }` values; actor, shipment, leg and timestamp come from the server.
Commands that do not change the status or carrier return 422 and create no event. This differs
from an idempotent PATCH. Arbitrary metadata and client-controlled actor or parent IDs return 400.

## Global administrator exception

The tenant rules above apply to `admin`, `dispatcher` and `customer`. `super_admin` can
access resources across organizations. Collection reads/creation for shipments, carriers and
locations support explicit organization selection for that role. Shipment/leg references
must still be shared or belong to the shipment owner. See `USERS.md` for the full policy.
