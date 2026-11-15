# Locations

Both endpoints require `Authorization: Bearer <access token>` and return `Cache-Control: no-store`.

| Method | Endpoint | Roles | Result |
| --- | --- | --- | --- |
| POST | `/api/v1/locations` | super_admin, admin, dispatcher | 201 with `{ data: { location } }` |
| GET | `/api/v1/locations` | all authenticated roles | 200 with `{ data: { locations, pagination } }` |

New locations always belong to the authenticated user's organization. Lists include only shared
locations (`organizationId: null`) and locations of that organization, including for company administrators.
Creating shared locations or choosing an organization through this API is not allowed.

## Create

```json
{
  "name": "Chisinau warehouse",
  "type": "WAREHOUSE",
  "countryCode": "MD",
  "city": "Chisinau",
  "latitude": 47.01,
  "longitude": 28.86
}
```

Types are `CITY`, `WAREHOUSE`, `AIRPORT` and `OTHER`. Names are trimmed and must contain 1–255
characters. Country codes are trimmed, uppercased and must contain two ASCII letters; registry
membership is not checked. Latitude must be a JSON number from -90 to 90, longitude from -180
to 180. City is optional or null; when supplied, it is trimmed and must contain 1–100 characters.

Optional `iataCode` is null or three ASCII letters, trimmed and uppercased. Non-null IATA codes
are allowed only for airports. Duplicates within the same organization return 409, including
concurrent requests. A shared airport or another organization's airport may use the same code.
Unknown fields, including `organizationId` and `id`, return 400.

Responses contain `id`, `organizationId`, `name`, `type`, `countryCode`, `city`, `latitude`,
`longitude`, `iataCode`, `createdAt` and `updatedAt`. Timestamps use ISO 8601 UTC.

## List and use in shipments

Example: `GET /api/v1/locations?page=1&pageSize=20&type=AIRPORT&countryCode=MD&city=Chisinau&iataCode=RMO`.

All filters are optional and combined. Country and IATA codes are uppercased; city uses an exact,
case-insensitive match. Unknown and repeated parameters return 400. Page defaults to 1 (maximum
1,000,000), page size defaults to 20 (maximum 100); both must be positive integers.

Results are ordered by `createdAt DESC, id DESC`. Pagination contains `page`, `pageSize`, `total`
and `totalPages`. Rows and total use the same repeatable-read snapshot.
Lists use an organization-scoped Redis cache with a default 300-second TTL. Successful creation
invalidates all location pages/filters for that organization; authentication still runs on hits.
See `CACHE.md` for configuration, consistency and failure behavior.

Create two locations, copy their `data.location.id` values and use them as `originLocationId`
and `destinationLocationId` in `POST /api/v1/shipments` (see `SHIPMENTS.md`). No direct database
inserts are needed for this workflow. This step does not add location updates or deletion.

## Global administrator exception

The tenant rules above apply to `admin`, `dispatcher` and `customer`. `super_admin` can
access resources across organizations. Collection reads/creation for shipments, carriers and
locations support explicit organization selection for that role. Shipment/leg references
must still be shared or belong to the shipment owner. See `USERS.md` for the full policy.
