# Reference-data caching

GET `/api/v1/carriers` and GET `/api/v1/locations` use Redis cache-aside in their service
layer. PostgreSQL remains the source of truth. Cache misses run the existing repeatable-read
transaction for rows and totals, serialize the complete result and store it with a TTL.
There are no new dependencies or database migrations.

Authentication and request validation run before the service, including on cache hits.
The cached response is validated with Zod and may contain only shared records and records
owned by the authenticated organization. Malformed JSON, invalid DTOs and foreign records
cause a reload from PostgreSQL. HTTP responses still use `Cache-Control: no-store`; this
server-side cache does not permit browser or proxy caching.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `REFERENCE_CACHE_TTL_SECONDS` | `300` | Page TTL in seconds, integer from 0 to 86400; 0 disables caching |
| `CACHE_COMMAND_TIMEOUT_MS` | `200` | Deadline for one complete cache lookup, fill or invalidation operation |

Configuration follows the existing `.env.local` and injected DEV/PROD environment rules.
No cache-specific credentials are needed; the existing Redis client is reused. Startup and
readiness still require Redis as before. Runtime cache failures fall back to PostgreSQL.

## Keys and invalidation

Each deployment uses `mtms:{APP_ENV}:reference:v1` as its namespace. A page key is:

```text
mtms:{APP_ENV}:reference:v1:{resource}:{organizationId}:{sharedGeneration}:{ownedGeneration}:{filterHash}
```

`resource` is `carriers` or `locations`. The organization comes from authentication, not
query input. `filterHash` is a SHA-256 hash of sorted, validated filter entries, including
page and page size. Undefined filters are omitted; country/IATA normalization and pagination
defaults happen in the request schema. Case-insensitive city queries with different casing
can occupy separate keys, preserving PostgreSQL's case-matching semantics.

Generation metadata keys have this shape:

```text
mtms:{APP_ENV}:reference:v1:{resource}:shared:generation
mtms:{APP_ENV}:reference:v1:{resource}:{organizationId}:generation
```

Metadata contains random UUIDs and expires after twice the configured page TTL. On a miss,
`SET NX EX` initializes a new generation; simultaneous readers use the winner. Eviction or
expiration creates a fresh UUID, so old pages cannot become active again.

After a successful POST, the service rotates that organization's resource generation and
awaits the attempt before returning. Every page/filter for that resource is then a miss;
other organizations and the other resource retain their cached pages. Old page keys expire
naturally. Invalidation uses no `KEYS`, key scans or global flushes.

An in-flight read may still return its earlier database snapshot to its original caller.
It writes only to the generations captured before reading, so it cannot refill the newly
active cache after a successful invalidation. This works across processes sharing Redis.
Concurrent identical cache misses may each query PostgreSQL; stampede locking is not included.

Shared records are currently read-only through HTTP. A future shared-catalog mutation must
call `ReferenceCache.invalidateShared(resource)` after committing, invalidating that resource
for all organizations. Future update/delete endpoints must also invalidate after commit.
Direct SQL writes, imports and external writers must use the same invalidation contract;
otherwise changes become visible through cache expiration.

## Failure behavior

Offline Redis, failed commands and bounded cache timeouts do not turn successful database
operations into errors. Queued commands receive an abort signal on timeout. The cache layer
logs safe warnings without cached payloads, filter values or credentials. Database failures
continue to propagate normally and are not cached as empty results.

This is best-effort invalidation across PostgreSQL and Redis. A failed invalidation or process
failure between the database commit and invalidation can leave old cached pages until their
TTL expires, including after Redis recovers. There is no distributed transaction or durable
invalidation retry. A command already sent to Redis may still execute after its caller times
out. Keep the TTL appropriate to acceptable reference-data staleness. This cache is not used
to authorize requests or validate shipment locations/carriers; those checks still query PostgreSQL.

## Verification

Unit tests use an in-memory store to cover TTL, scope/filter keys, invalidation, concurrent
refills, corrupt entries, disabled/offline behavior and command deadlines. PostgreSQL API
tests exercise both services with caching enabled and verify tenant isolation and creation
invalidation. Optional real Redis tests use `TEST_REDIS_URL` (see `TESTING.md`); CI runs them
against a temporary Redis 8 service.

## Administrator scope

Global (`super_admin`) reference lists bypass Redis. When a global administrator selects an
organization, lists use that organization's normal cache. Creation invalidates the selected
organization, regardless of the administrator's associated organization. Company `admin`
accounts continue to use only their own organization's cached lists. See `USERS.md`.
