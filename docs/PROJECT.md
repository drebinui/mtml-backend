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

### Admin

- Manage users and organizations.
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

For the MVP, admin and dispatcher access should also have explicitly defined organization scopes rather than assuming unrestricted global access.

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

The database schema is preliminary and should be reviewed before implementing migrations.

## 6. Shipment lifecycle

Proposed shipment statuses:

- `DRAFT`
- `PLANNED`
- `IN_PROGRESS`
- `COMPLETED`
- `CANCELLED`

Proposed leg statuses:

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
| POST | `/auth/refresh` | Refresh access token |
| POST | `/auth/logout` | Revoke session |
| GET | `/users/me` | Current user |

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

### External integrations

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/integrations/road-routes` | Road route information |
| GET | `/integrations/flights/:flightNumber` | Flight information |

The API contract will be refined and documented using OpenAPI.

## 8. WebSocket functionality

Use Socket.IO for real-time updates.

Clients can subscribe to shipment-specific rooms:

`shipment:{shipmentId}`

Example events:

- `shipment:updated`
- `shipment:status_changed`
- `leg:updated`
- `leg:status_changed`
- `tracking:position_updated`

### Requirements

- Authenticate socket connections.
- Authorize access to shipment rooms.
- Emit events after successful database transactions.
- Keep event payloads consistent.
- Avoid exposing data between organizations.

For the MVP, Socket.IO may operate in a single backend instance.

A Redis adapter or another distributed event mechanism may be introduced when horizontal scaling becomes necessary.

## 9. Redis caching

Use the cache-aside pattern.

Initial caching candidates:

- Shipment details.
- Shipment lists where appropriate.
- Carrier reference data.
- Location reference data.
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

The exact hosting provider has not yet been selected.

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
- `JWT_REFRESH_SECRET`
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

CI should execute:

1. Install dependencies.
2. Lint.
3. Typecheck.
4. Run tests.
5. Build application.
6. Build Docker image.

Deployment strategy:

- Pull requests: validation.
- `develop`: DEV deployment.
- `main` or tagged release: controlled PROD deployment.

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
- Configure linting and formatting.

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

The project was initially configured manually on macOS.

The developer confirmed successful setup and testing of:

- Node.js and npm.
- Git.
- Docker Compose.
- Express.js with TypeScript.
- `/health` endpoint.
- TypeScript type checking.
- TypeScript compilation.

PostgreSQL 18 and Redis 8 configuration through Docker Compose, Knex connection, and Redis connection were subsequently provided as implementation instructions.

**Their successful implementation has not yet been confirmed.**

Codex must inspect the actual repository before determining the next task.

## 20. First task for Codex

Inspect the repository and compare the implementation with this document.

Identify:

- Existing application structure.
- Installed dependencies.
- Environment configuration.
- Docker Compose configuration.
- PostgreSQL connectivity.
- Redis connectivity.
- TypeScript configuration.
- Missing infrastructure components.

Report the current state and propose the next small implementation milestone.

Do not modify code during the initial inspection unless explicitly requested.
