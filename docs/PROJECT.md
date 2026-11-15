# Multimodal Transport Management System (MTMS)

## 1. Project description

MTMS is a backend application for managing multimodal freight transportation involving road and air transport.

The system allows logistics companies to create shipments, divide them into transportation legs, assign carriers, track execution, maintain event history, and receive real-time updates.

The initial implementation focuses on backend architecture, logistics business logic, external API integrations, and production-oriented infrastructure.

A frontend application and a mobile driver application are outside the initial scope.

## 2. Project goals

The main goals are to build a backend system demonstrating:

- REST API development with Node.js and Express.
- TypeScript application architecture.
- Relational database design.
- PostgreSQL transactions and migrations.
- Authentication and role-based authorization.
- Redis caching.
- WebSocket communication.
- Third-party API integration.
- Automated testing.
- Docker-based deployment.
- CI/CD pipelines.
- Environment separation between LOCAL, DEV, and PROD.

The application should be designed for realistic business scenarios while keeping the first version manageable.

## 3. Core business concept

A shipment represents a freight movement from an origin to a destination.

Each shipment contains one or more transportation legs.

Each leg represents a specific transportation segment performed by a carrier.

Supported transport modes in the MVP:

- `ROAD`
- `AIR`

### Example

A shipment from Chișinău, Moldova, to New York, USA:

| Leg | Mode | Origin | Destination |
|---|---|---|---|
| 1 | ROAD | Chișinău | Frankfurt Airport |
| 2 | AIR | Frankfurt Airport | New York JFK |
| 3 | ROAD | New York JFK | Final warehouse |

Each leg can have:

- Its own carrier.
- Planned departure and arrival.
- Actual departure and arrival.
- Execution status.
- Tracking events.

The shipment has an overall status derived from its transportation lifecycle.

## 4. User roles

### Global administrator (`super_admin`)

- Access resources across every organization.
- Create and list users in any organization, including global administrators.
- Select an organization when creating shipments, carriers or locations.
- Use organization management when that API is implemented.

### Company administrator (`admin`)

- Create and list users only within their own organization.
- Manage carriers and locations.
- Access authorized system administration functions.
- Manage shipments according to administrative permissions.

### Dispatcher

- Create and update shipments.
- Add and update transportation legs.
- Assign carriers.
- Update operational statuses.
- View shipment tracking and event history.

### Customer

- View shipments belonging to their organization.
- View authorized shipment details.
- View tracking events.
- Receive shipment updates.

Customers must not access shipments belonging to other organizations.

Company administrators, dispatchers and customers remain organization-scoped. Only `super_admin`
has global access, derived from the current database role. A company administrator cannot create
a global administrator. All users retain an associated organization for identity/default creation;
this association does not restrict the global administrator. See `USERS.md`.

## 5. Main domain entities

### Organization

Represents a logistics company or customer organization.

Initial fields:

- `id`
- `name`
- `created_at`
- `updated_at`

### User

Represents an authenticated user.

Initial fields:

- `id`
- `organization_id`
- `email`
- `password_hash`
- `first_name`
- `last_name`
- `role`
- `created_at`
- `updated_at`

### Carrier

Represents a company performing transportation.
Carriers may be shared (`organization_id` is null) or owned by an organization.
Each carrier initially supports one transport mode: `ROAD` or `AIR`.

Initial fields:

- `id`
- `name`
- `transport_mode`
- `organization_id` (nullable)
- `created_at`
- `updated_at`

### Location

Represents a warehouse, city, airport, or another logistics point.
Locations may be shared (`organization_id` is null) or owned by an organization.

Initial fields:

- `id`
- `name`
- `type`
- `organization_id` (nullable)
- `country_code`
- `city` (nullable)
- `latitude`
- `longitude`
- `iata_code` (nullable)
- `created_at`
- `updated_at`

IATA codes are optional and allowed only for airports. Non-null codes are unique among shared locations
and separately within each organization's locations. See `docs/DATABASE.md` for implemented types and constraints.

### Shipment

Represents the overall freight movement.
Reference numbers are unique within an organization. New shipments default to `DRAFT`.

Initial fields:

- `id`
- `organization_id`
- `reference_number`
- `origin_location_id`
- `destination_location_id`
- `status`
- `description`
- `created_by`
- `created_at`
- `updated_at`

### ShipmentLeg

Represents one transportation segment.
Sequences are positive and unique within a shipment. New legs default to `PENDING`.
Carriers and planned/actual dates may be unknown initially. Arrival cannot precede the corresponding departure.

Initial fields:

- `id`
- `shipment_id`
- `sequence`
- `transport_mode`
- `carrier_id` (nullable)
- `origin_location_id`
- `destination_location_id`
- `status`
- `planned_departure_at` (nullable)
- `planned_arrival_at` (nullable)
- `actual_departure_at` (nullable)
- `actual_arrival_at` (nullable)
- `created_at`
- `updated_at`

### ShipmentEvent

Represents a shipment lifecycle event.
An event may reference only a leg of its own shipment. Metadata is a JSON object, defaulting to `{}`.
Initial types are `SHIPMENT_CREATED`, `SHIPMENT_STATUS_CHANGED`, `LEG_CREATED`, `LEG_STATUS_CHANGED`
and `CARRIER_ASSIGNED`. Events have no `updated_at`; the application should preserve existing history.

Initial fields:

- `id`
- `shipment_id`
- `shipment_leg_id` (nullable)
- `event_type`
- `description`
- `metadata`
- `created_by` (nullable)
- `created_at`

### TrackingPosition

Represents a geographic position reported for a shipment or leg.
Coordinates use WGS 84. `recorded_at` is the measurement time, while `created_at` is the ingestion time.
A referenced leg must belong to the same shipment.

Initial fields:

- `id`
- `shipment_id`
- `shipment_leg_id` (nullable)
- `latitude`
- `longitude`
- `recorded_at`
- `created_at`

### Notification

Represents a user-facing notification.
Payloads are JSON objects. Null `read_at` means unread. Deleting a user cascades to their notifications.
Initial types are `SHIPMENT_STATUS_CHANGED`, `LEG_STATUS_CHANGED`, `CARRIER_ASSIGNED` and `SYSTEM_MESSAGE`.

Initial fields:

- `id`
- `user_id`
- `shipment_id` (nullable)
- `type`
- `payload`
- `read_at` (nullable)
- `created_at`

### RefreshToken

Stores refresh-token session information.
Only unique lowercase SHA-256 hex hashes are stored. `family_id` groups tokens of one session across rotations.
Deleting a user cascades to their refresh tokens. Rotation and reuse detection belong to the authentication service.

Initial fields:

- `id`
- `user_id`
- `token_hash`
- `family_id`
- `expires_at`
- `revoked_at` (nullable)
- `created_at`

The initial schema is implemented through eleven Knex migrations, including the new global-administrator role constraint. See `DATABASE.md` for constraints,
indexes and migration operations. Tracking positions and notifications currently have storage only.

## 6. Shipment lifecycle

Implemented shipment statuses:

- `DRAFT`
- `PLANNED`
- `IN_PROGRESS`
- `COMPLETED`
- `CANCELLED`

Implemented leg statuses:

- `PENDING`
- `READY`
- `IN_PROGRESS`
- `COMPLETED`
- `CANCELLED`

Status transitions must be validated in the service layer.

Example:

`DRAFT → PLANNED → IN_PROGRESS → COMPLETED`

Cancellation should be handled explicitly.

A shipment should not be marked completed unless its required transportation legs are completed.

Implemented transition rules, completion conditions and command-event semantics are documented
in `docs/SHIPMENTS.md` and `docs/SHIPMENT-LEGS.md`.

## 7. REST API

Base prefix:

`/api/v1`

### Authentication

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/auth/login` | Authenticate |
| POST | `/auth/signup` | Register a new company and its first company administrator |
| POST | `/auth/refresh` | Refresh access token |
| POST | `/auth/logout` | Revoke session |
| GET | `/users/me` | Current user |
| POST | `/users` | Create a user (company or global administrator) |
| GET | `/users` | List authorized users with pagination and filters |

### Shipments

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/shipments` | List shipments |
| POST | `/shipments` | Create shipment |
| GET | `/shipments/:id` | Shipment details |
| PATCH | `/shipments/:id` | Update shipment |
| GET | `/shipments/:id/legs` | List shipment legs |
| POST | `/shipments/:id/legs` | Create transportation leg |
| GET | `/shipments/:id/events` | Shipment event history |

### Transportation legs

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/legs/:id` | Leg details |
| PATCH | `/legs/:id` | Update leg |
| POST | `/legs/:id/events` | Record leg event |

### Reference data

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/carriers` | List carriers |
| POST | `/carriers` | Create carrier |
| GET | `/locations` | List locations |
| POST | `/locations` | Create location |

### External integrations (planned; not implemented)

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/integrations/road-routes` | Road route information |
| GET | `/integrations/flights/:flightNumber` | Flight information |

The implemented HTTP API contract is documented in `openapi.yaml`. Planned integrations above
are not available endpoints yet.

## 8. WebSocket functionality

Socket.IO is attached to the existing HTTP server at `/socket.io` in a single backend instance.
Both WebSocket and HTTP long-polling transports are supported. Access JWTs are supplied through
`auth.accessToken`; query-string tokens are not accepted as credentials.

Clients send `shipment:subscribe` with `{ shipmentId }` to join `shipment:{shipmentId}` and
`shipment:unsubscribe` to leave. Commands require acknowledgement callbacks. Current sessions
and organization-scoped shipment access are checked for subscriptions and before each delivery.
Company roles may subscribe to their own organization's shipments; `super_admin` may subscribe
across organizations. The current database role is checked again before each delivery. Connections close at JWT expiration and must reconnect with a fresh token.

Implemented notifications are `shipment:updated`, `shipment:status_changed`, `leg:updated`
and `leg:status_changed`. Services publish only after successful database transactions. Payloads
contain resource IDs and an emission timestamp; clients retrieve current details through REST.
No notifications are published for rolled-back operations. Delivery errors do not undo commits.

Delivery is best effort, without replay or an outbox. Reconnecting clients must subscribe again
and refresh REST state/history. Connection recovery is not enabled. A Redis adapter and durable
outbox remain future work. Tracking updates are deferred until the tracking API exists.
See `WEBSOCKET.md` for the protocol, authorization, limits and shutdown behavior.

## 9. Redis caching

The Redis client, startup checks and readiness probes are implemented. Carrier and location
list APIs use cache-aside with a default 300-second TTL, environment/organization/filter/page
keys, Zod response validation and generation invalidation after successful creation. Redis
command failures and timeouts fall back to PostgreSQL. See `CACHE.md` for configuration,
concurrency behavior and the limits of best-effort invalidation.

Implemented caching:

- Carrier lists, including pagination and filters.
- Location lists, including pagination and filters.

Future candidates:

- Shipment details.
- Shipment lists where appropriate.
- External API responses.

Example keys:

`mtms:shipment:{organizationId}:{shipmentId}`

`mtms:route:{routeHash}`

`mtms:flight:{flightNumber}:{date}`

Use TTL values appropriate to the data.

Invalidate or update relevant cache entries after mutations.

Avoid caching sensitive data without explicit access-control and isolation considerations.

## 10. External API integrations

### OpenRouteService

Purpose:

- Road routing.
- Distance calculations.
- Estimated travel duration.
- Route geometry.

Example internal endpoint:

`GET /api/v1/integrations/road-routes`

Requirements:

- API key in environment configuration.
- Timeout and error handling.
- Redis caching.
- Normalized response DTO.
- Automated tests using mocked provider responses.

General-purpose road routing must not be treated as truck-specific routing without appropriate vehicle restrictions.

### AeroDataBox

Purpose:

- Flight schedules.
- Flight status.
- Departure and arrival information.
- Delay information when available.

Example internal endpoint:

`GET /api/v1/integrations/flights/:flightNumber?date=YYYY-MM-DD`

Requirements:

- Provider credentials in environment configuration.
- Error handling and timeouts.
- Redis caching.
- Response normalization.
- Mocked tests.

Flight tracking information does not directly establish the location or delivery status of cargo.

### Future integrations

Potential additions:

- OpenWeather.
- Geocoding providers.
- Air cargo tracking providers.
- Shipment document services.

These are not required for the initial MVP.

## 11. Environment strategy

### LOCAL

Development on macOS.

- Node.js runs locally.
- PostgreSQL runs in Docker.
- Redis runs in Docker.
- `.env.local` contains local configuration.
- Hot reload uses `tsx watch`.

### DEV

Remote integration/testing environment.

- Dockerized backend.
- Separate PostgreSQL database.
- Separate Redis.
- Independent API credentials.
- Automated deployment from the development branch.
- HTTPS.

### PROD

Production environment.

- Dockerized backend.
- Dedicated production database.
- Dedicated Redis.
- Production credentials.
- HTTPS.
- Structured logging.
- Monitoring and backups.
- Controlled deployments and rollback procedures.

The initial DEV target is a Hetzner VPS. A private, loopback-only Compose configuration
and manual SSH-tunnel runbook are available in `DEPLOYMENT.md`; public HTTPS and automated
deployment remain future work. PROD hosting is not finalized.

## 12. Configuration

Use two distinct environment variables:

`NODE_ENV`:

- `development`
- `test`
- `production`

`APP_ENV`:

- `local`
- `dev`
- `prod`

Other expected variables:

- `PORT`
- `DATABASE_URL`
- `REDIS_URL`
- `JWT_ACCESS_SECRET`
- `JWT_REFRESH_SECRET` (reserved legacy setting; opaque refresh tokens do not use it)
- `OPENROUTESERVICE_API_KEY`
- `AERODATABOX_API_KEY`

Validate environment configuration during application startup.

Do not commit secrets.

## 13. Error handling

Implement centralized Express error middleware.

Suggested error categories:

- Validation errors.
- Authentication errors.
- Authorization errors.
- Resource not found.
- Business rule violations.
- External provider errors.
- Unexpected internal errors.

Use appropriate HTTP status codes and consistent JSON error structures.

Do not expose stack traces in production API responses.

## 14. Testing strategy

### Unit tests

Test isolated business logic:

- Shipment status transitions.
- Leg status transitions.
- Authorization rules.
- DTO transformations.
- Cache key generation.

### Integration tests

Test:

- HTTP endpoints.
- Request validation.
- Authentication.
- Database repositories.
- Transactions.
- Organization isolation.

### End-to-end tests

Test complete business scenarios:

1. Authenticate a dispatcher.
2. Create a shipment.
3. Add road and air legs.
4. Assign carriers.
5. Update transportation statuses.
6. Record events.
7. Retrieve shipment history.
8. Verify authorization boundaries.

Use dedicated test databases.

## 15. Docker and CI/CD

### Docker

Provide:

- Production Dockerfile.
- Local Docker Compose for PostgreSQL and Redis.
- Container health checks.
- Persistent database volumes.
- Environment-specific configuration.

### GitHub Actions

The GitHub Actions workflow runs on pushes to `main` and executes:

1. Install dependencies.
2. Lint.
3. Typecheck.
4. Run tests with temporary PostgreSQL 18 and Redis 8 services.
5. Build application.
6. Build Docker image.
7. Publish the checked image to GHCR with a commit SHA tag and record its digest.

The same built image is published for manual deployment. Pull request events and other
branches do not trigger the current workflow. Automated DEV/PROD deployment is not configured.
See `CI.md` for the current setup. Future deployment must promote the same tested image from
DEV to PROD; PROD requires explicit approval.

Do not introduce deployment credentials until the hosting environment is selected.

## 16. MVP scope

The first release should support:

- Authentication and authorization.
- Organizations and users.
- Shipment creation and retrieval.
- Road and air transportation legs.
- Carrier assignment.
- Shipment and leg status updates.
- Event history.
- Real-time shipment updates.
- Redis caching.
- Road routing integration.
- Flight information integration.
- Automated tests.
- Docker deployment.
- Basic CI/CD.

## 17. Out of scope for MVP

The following features are explicitly deferred:

- Payment processing.
- Freight pricing and invoicing.
- Customs declarations.
- Automated route optimization.
- Advanced warehouse management.
- CMR/AWB document generation.
- Full mobile driver application.
- GPS hardware integrations.
- Enterprise analytics.
- Multi-region deployment.

## 18. Implementation roadmap

### Phase 1 — Foundation

- Initialize Express and TypeScript.
- Configure environments.
- Configure Docker Compose.
- Connect PostgreSQL and Redis.
- Add logging and centralized errors.
- Add configuration validation.
- Configure linting (implemented with Oxlint); formatting remains optional future work.

### Phase 2 — Database

- Define initial database schema.
- Configure Knex migrations.
- Implement organizations.
- Implement users.
- Add initial seed data.
- Implement repository layer.

### Phase 3 — Authentication

- Password hashing.
- JWT authentication.
- Refresh-token rotation.
- Role-based authorization.
- Organization access restrictions.
- Authentication tests.

### Phase 4 — Core logistics

- Carriers.
- Locations.
- Shipments.
- Transportation legs.
- Status transitions.
- Event history.
- Transactions.
- Pagination and filtering.

### Phase 5 — Real-time functionality

- Socket.IO integration.
- Authentication and room authorization.
- Shipment update events.
- Tracking updates.

### Phase 6 — Caching

- Redis cache service.
- Cache-aside implementation.
- TTL configuration.
- Cache invalidation.
- Cache tests.

### Phase 7 — External integrations

- OpenRouteService client.
- AeroDataBox client.
- Provider DTO normalization.
- Timeouts and error handling.
- Redis caching.
- Integration tests.

### Phase 8 — Production readiness

- OpenAPI documentation.
- Health and readiness checks.
- Docker production image.
- GitHub Actions CI.
- DEV deployment.
- PROD deployment.
- Logging and monitoring.
- Security review.

## 19. Current implementation status

The repository includes the following implemented components:

| Area | Current implementation |
| --- | --- |
| Foundation | Express, strict TypeScript, validated environment configuration, Pino request logging and centralized errors |
| Lifecycle | Dependency checks, bounded startup/shutdown, `/health` and `/ready` |
| Infrastructure | Local PostgreSQL 18 and Redis 8 Compose services, Knex pool, Redis client and a multi-stage Node.js 24 Dockerfile |
| Database | Eleven migrations covering organizations, users, reference data, shipments, legs, history, tracking, notifications and refresh tokens |
| Authentication | Company-admin signup with atomic company/session creation, scrypt passwords, local bootstrap, login, JWTs, refresh rotation/reuse detection, logout and `/users/me` |
| Authorization | Global super_admin, company-scoped admin/dispatcher/customer, current database roles and safe foreign-resource errors |
| Users | Admin-only creation/listing, password hashing, company isolation, global organization/role/email filters and pagination |
| Logistics | Carrier/location list and create APIs; shipment/leg list, create, details and update APIs; carrier assignment and event history |
| Business rules | Status transitions, completion conditions, route connectivity and known planned-time ordering, transactions and concurrent mutation locks |
| Real-time | Authenticated Socket.IO subscriptions, tenant checks, post-commit shipment/leg notifications and lifecycle cleanup |
| Verification | Vitest/Supertest unit and integration suites, optional real PostgreSQL tests, separate Docker smoke tests, typecheck and Oxlint |
| Caching | Redis cache-aside for carrier/location lists, configurable TTL, scoped invalidation, validation and failure fallback |
| CI | GitHub Actions checks, application/Docker builds and GHCR publication on push to `main` |
| DEV backups | Manual SSH exports to encrypted Mac disk images, including HTTPS configuration, failure-path tests and an isolated restore runbook |
| Reverse proxy | Optional explicit IP allowlist in Express; DEV Caddy uses a dedicated network and a fixed trusted address |
| DEV deployment | `sudo mtms-deploy` resolves the checked GHCR `dev` channel, saves a local before-state backup, applies migrations and waits for backend readiness; operator reports working |
| Monitoring | Disabled-by-default PROD profile, frontend/API email monitoring runbook and systemd host checks; requires future PROD offsite backup job and explicit activation. DEV checks remain manual |
| Contracts | OpenAPI for implemented HTTP endpoints and focused documentation under `docs/` |

User creation/listing and public signup for a new company's `admin` are implemented. General
organization management and user updates/deletion are not. Signup cannot choose a role or join
an existing company. Initial administrator bootstrap is LOCAL-only and can explicitly create a
`super_admin` in an empty database. Existing company administrators are never promoted automatically.
Caching for shipments/external providers, external provider clients, tracking APIs, notification
APIs and automated remote deployment remain unimplemented. Initial DEV configuration and a
manual deployment runbook target Hetzner. The operator reports successful GHCR publication,
DEV startup, HTTPS API access and manual backup/restore checks. Applying the new fixed
proxy network/trust configuration and verifying an expanded HTTPS backup remain pending.
There is no distributed Socket.IO adapter or durable real-time event delivery.

Implementation presence does not establish the health of a deployed environment. Use the
checks in `TESTING.md`, `DATABASE.md`, `DOCKER.md` and `DIAGNOSTICS.md` for verification.
Database tests require a dedicated local database ending in `_test`; otherwise they are skipped.

## 20. Next incremental milestones

Implement and review these separately:

1. Extend caching only where useful, with explicit consistency, authorization and invalidation
   rules; carrier/location list caching is already implemented.
2. Implement organization management and a separately authorized DEV/PROD provisioning workflow;
   user creation/listing and the two administrator scopes are implemented.
3. Add external integrations one provider at a time, with normalized DTOs, timeouts and mocks.
4. Define tracking ingestion and access rules before implementing tracking endpoints and events.
5. Verify GHCR publication and DEV deployment, then configure HTTPS and backups; deploy to PROD only
   with explicit approval.

Before each change, inspect the relevant implementation and agree on significant business or
architectural decisions. This document combines implemented behavior and future scope; the
status table above and focused module documentation identify what is currently available.
