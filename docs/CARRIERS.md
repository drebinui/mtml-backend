# Carriers

Both endpoints require `Authorization: Bearer <access token>` and return `Cache-Control: no-store`.

| Method | Endpoint | Roles | Result |
| --- | --- | --- | --- |
| POST | `/api/v1/carriers` | super_admin, admin, dispatcher | 201 with `{ data: { carrier } }` |
| GET | `/api/v1/carriers` | all authenticated roles | 200 with `{ data: { carriers, pagination } }` |

## Create

```json
{
  "name": "Example Road Carrier",
  "transportMode": "ROAD"
}
```

Both fields are required. Name is trimmed and must contain 1–255 characters; duplicate names
are allowed. Each carrier supports one transport mode, `ROAD` or `AIR` (uppercase).
The organization is assigned from the authenticated user. Creating shared carriers or choosing
an organization through this API is not allowed, including for company administrators. Unknown fields
such as `id` and `organizationId` return 400. Customers cannot create carriers (403).

Responses contain `id`, `organizationId`, `name`, `transportMode`, `createdAt` and `updatedAt`.
Timestamps use ISO 8601 UTC. Shared carriers have `organizationId: null` and are read-only here.

## List

Example: `GET /api/v1/carriers?page=1&pageSize=20&transportMode=ROAD`.

Only shared carriers and carriers of the authenticated user's organization are visible.
The optional `transportMode` filter applies to both groups. Foreign carriers are excluded from
both rows and totals. Page defaults to 1 (maximum 1,000,000), page size defaults to 20 (maximum
100). Both must be positive integers. Unknown and repeated query parameters return 400.

Results are ordered by `createdAt DESC, id DESC`. Pagination contains `page`, `pageSize`, `total`
and `totalPages` (zero for empty results). Rows and total use the same repeatable-read snapshot.
Lists use an organization-scoped Redis cache with a default 300-second TTL. Successful creation
invalidates all carrier pages/filters for that organization; authentication still runs on hits.
See `CACHE.md` for configuration, consistency and failure behavior.
This step does not add carrier updates, deletion or shipment-leg assignment.

## Global administrator exception

The tenant rules above apply to `admin`, `dispatcher` and `customer`. `super_admin` can
access resources across organizations. Collection reads/creation for shipments, carriers and
locations support explicit organization selection for that role. Shipment/leg references
must still be shared or belong to the shipment owner. See `USERS.md` for the full policy.
