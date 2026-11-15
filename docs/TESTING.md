# Testing

Use Node.js 24, matching the Docker image. Install locked dependencies with `npm ci`.
Vitest runs TypeScript tests in Node.js; Supertest exercises Express through temporary
local HTTP listeners without starting `src/server.ts`.

## Commands

```bash
npm test                  # All unit and integration tests, one run
npm run test:unit         # Unit tests only
npm run test:integration  # HTTP and optional database integration tests
npm run test:watch        # Watch mode for local development
```

These commands do not run TypeScript typechecking or the production build.
Vitest transpiles test sources but does not replace `npm run typecheck` or `npm run build`.
Run `npm run lint` separately for static lint checks. GitHub Actions runs linting,
typechecking, tests with PostgreSQL and Redis, application compilation and a Docker image build
on every push to `main`; see `CI.md` for details.

`vitest.config.mts` explicitly selects `tests/unit/**/*.test.ts` and
`tests/integration/**/*.test.ts`, uses `NODE_ENV=test`, restores spies and stubbed
environment variables, and limits test and hook execution time.
Docker smoke tests are separate (`npm run test:docker`); see `DOCKER.md` for their prerequisites.

## Foundation coverage

- Configuration: defaults, invalid values, numeric boundaries, secret-safe errors,
  `.env.local` loading and override precedence, injected DEV/PROD settings and `.env.example`.
- Diagnostics: independent liveness, readiness success/failure, timeout, recovery,
  lifecycle state, HEAD semantics, non-cacheable responses and request IDs.
- Errors: JSON 404 across methods, known application errors, Zod issues, malformed or
  oversized JSON, unsupported encodings/charsets, asynchronous failures, safe production
  responses, partial-response failures and single completion logging.
- Logging: structured output, filtering, redaction, child context and correlation.
- Lifecycle: dependency checks, startup cancellation, shutdown deadlines, request draining,
  port conflicts, repeated signals and fatal process events.
- Authentication foundation: salted scrypt hashes, password verification, bootstrap validation,
  local-only command guards and secret-safe CLI errors (see `AUTH.md`).
- Login: JWT signatures and expiration, browser cookies, input validation, generic authentication
  errors, rate limits, session persistence failure and secret-safe logging.
- Sessions: atomic refresh rotation, committed family revocation after reuse, concurrent
  refresh/logout, rollback on insert failure, expiration, JWT middleware and `/users/me`.
- Authorization: explicit role allowlists, current database roles over stale JWT claims,
  rejected client-supplied roles, missing authentication and revoked sessions.
- Shipments (PostgreSQL): creation and event transaction, roles, tenant and location isolation,
  validation, duplicate references, pagination, filtering and rollback after event failure.
- Locations (PostgreSQL): creation, role restrictions, shared and owned visibility, coordinates,
  IATA constraints and concurrent duplicates, pagination, filters and location-to-shipment workflow.
- Carriers (PostgreSQL): creation, roles, shared and owned visibility, transport-mode validation
  and filtering, duplicate names, pagination and tenant-scoped totals.
- Shipment legs (PostgreSQL): parent and resource isolation, carrier mode, planned date validation,
  numeric ordering, pagination, duplicate sequences, atomic events and rollback after failure.
- Resource updates: partial shipment and leg edits, null clearing, merged date/carrier checks,
  immutable ownership, role and tenant boundaries, event history and leg details.
- Lifecycle: approved status transitions, terminal states, completion checks, command events,
  rollback after either of two event inserts fails and concurrent completion versus leg creation.
- Route planning: unit checks for endpoints, connections and UTC chronology with missing dates;
  PostgreSQL checks for draft repair, cancelled legs, planned-route edits, atomic rollback and
  concurrent planning or insertion of individually valid but jointly conflicting legs.
- Socket.IO: real WebSocket/polling connections, JWT validation, room and organization isolation,
  safe errors, revoked sessions, token expiration, ordered notifications, unsubscribe and graceful shutdown.
  PostgreSQL shipment/leg tests verify publication after commit and no publication after rollback.
- Reference cache: TTL, tenant/filter/pagination keys, generation invalidation, concurrent refills,
  corrupt/foreign entries, timeouts and safe fallback. Reference-data HTTP suites exercise cached
  responses and invalidation against real PostgreSQL with an in-memory cache store.

Configuration tests use temporary files. HTTP tests inject dependency checks and do not
require PostgreSQL or Redis, Docker, `.env.local`, credentials or external API access.
Supertest and HTTP lifecycle tests need permission to bind ephemeral loopback ports.

## Optional PostgreSQL integration

Without `TEST_DATABASE_URL`, database integration tests are skipped explicitly.
To run them, provision a dedicated local PostgreSQL database whose name ends in `_test`
and supply its URL through the process environment. Never use DEV or PROD databases.
Tests create Knex migration metadata in that dedicated database. Bootstrap tests additionally
verify initial administrator creation, repeat rejection, transaction rollback and concurrent
attempts in their own temporary schema.
Login database tests use another temporary schema to verify real password checks and refresh-hash storage.

See `DATABASE.md` for the database test command. `.env.local` is not used to select the
integration-test database. A passing default test run does not establish real PostgreSQL
or Redis availability; that is verified separately by deployment probes and Docker checks.

## Optional Redis integration

Supply `TEST_REDIS_URL` through the process environment to run real Redis TTL, generation,
concurrent initialization and corrupt-entry recovery tests. Without it, that suite is skipped.
Use a dedicated loopback Redis instance and database **15**; other databases, non-loopback hosts
and URL query/fragment overrides are rejected. Never use DEV, PROD or the application Redis.
Tests use randomized key namespaces and delete only keys they write, without flushing databases.

```bash
TEST_REDIS_URL=redis://127.0.0.1:6379/15 npm test
```

To run both external-service suites, also set `TEST_DATABASE_URL` to a dedicated local PostgreSQL
database ending in `_test`. Neither test URL is loaded from `.env.local`. CI provisions both services.

## User management and administrator scopes

`users.test.ts` exercises real PostgreSQL user creation/listing, password verification and login,
company/global roles, privilege escalation rejection, duplicate-email races, transaction rollback,
pagination/filtering, session revocation and database-role demotion. It also verifies global
shipment/leg/reference access and publication/cache invalidation for the actual resource owner.
Socket.IO tests cover cross-company global subscriptions and loss of access after demotion.
The foundation migration suite includes the global-role migration; bootstrap tests cover explicit
global creation without changing the default company administrator role.

## Company signup

`signup.test.ts` verifies the public HTTP contract, strict input and fixed-role rules, JSON and
browser guards, cookie flags, independent signup rate limiting and safe failures without databases.
With `TEST_DATABASE_URL`, `signup-database.test.ts` verifies company/admin/session creation,
password and token hashing, login/refresh/logout, company isolation, duplicate-email races and
rollback after organization, user or session persistence fails. Signup uses the existing schema.
