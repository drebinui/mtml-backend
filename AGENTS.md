# AGENTS.md — MTMS Backend

## Project overview

This repository contains the backend for **Multimodal Transport Management System (MTMS)**, a logistics management application supporting road and air freight transportation.

The project is developed incrementally as a production-oriented backend application.

Read `docs/PROJECT.md` before implementing new functionality.

## Communication

- Communicate with the developer in Russian.
- Write source code, identifiers, comments, commit messages, and technical documentation in English.
- Explain significant architectural decisions before implementing them.
- Prefer incremental development over large, unreviewed changes.
- Ask for clarification when a requirement is ambiguous or involves a significant architectural decision.

## Technology stack

- Node.js (supported LTS)
- Express.js
- TypeScript (strict mode)
- PostgreSQL 18
- Knex.js
- Redis 8
- Socket.IO
- Axios
- Zod
- Pino
- Vitest
- Supertest
- Docker and Docker Compose
- GitHub Actions
- REST API with OpenAPI documentation

Do not introduce additional frameworks or replace existing technologies without discussing the change.

## Development environments

The application must support three isolated environments:

- **LOCAL:** macOS development machine.
- **DEV:** remote development/staging environment.
- **PROD:** production environment.

Use:

- `NODE_ENV` for Node.js runtime mode: `development`, `test`, or `production`.
- `APP_ENV` for deployment environment: `local`, `dev`, or `prod`.

### Local development

- Run Node.js directly on macOS using `tsx watch`.
- Run PostgreSQL and Redis through Docker Compose.
- Load local configuration from `.env.local`.
- Never commit credentials or environment files containing secrets.

### DEV and PROD

- Deploy the application using Docker.
- Keep configuration separate from application code.
- Use environment variables or a secret manager.
- Use independent databases and Redis instances.
- Prefer deploying the same tested Docker image to DEV and PROD.
- Do not run destructive database operations automatically.
- Do not deploy to PROD without explicit approval.

## Architecture

Use a modular monolith with clear separation of responsibilities.

Preferred request flow:

`Route → Controller → Service → Repository → Database`

Responsibilities:

- **Routes:** endpoint definitions and middleware composition.
- **Controllers:** HTTP request/response handling.
- **Services:** business logic and transaction orchestration.
- **Repositories:** database access.
- **Schemas:** Zod request validation.
- **Middleware:** authentication, authorization, errors, logging.
- **Integrations:** external API communication.
- **WebSocket layer:** real-time subscriptions and events.

Controllers must remain thin.

Business logic must not be implemented directly in route handlers.

Do not access PostgreSQL directly from controllers.

## Suggested project structure

```text
src/
├── config/
├── database/
│   ├── migrations/
│   ├── seeds/
│   └── knex.ts
├── cache/
├── middleware/
├── modules/
│   ├── auth/
│   ├── users/
│   ├── organizations/
│   ├── shipments/
│   ├── shipment-legs/
│   ├── carriers/
│   ├── locations/
│   ├── tracking/
│   └── notifications/
├── integrations/
│   ├── aviation/
│   └── routing/
├── websocket/
├── utils/
├── app.ts
└── server.ts

tests/
├── unit/
├── integration/
└── e2e/

docs/
└── PROJECT.md
```

Adjust the structure only when there is a clear technical reason.

## API conventions

- Base prefix: `/api/v1`.
- Use RESTful resource naming.
- Use plural resource names.
- Use appropriate HTTP status codes.
- Validate incoming data using Zod.
- Use centralized error handling.
- Return consistent JSON responses.
- Support pagination and filtering for collection endpoints.
- Use UUIDs for primary resource identifiers.
- Store timestamps in UTC.
- Do not expose internal error details or secrets to API consumers.

## Database rules

- Use PostgreSQL with Knex.
- All schema changes must use migrations.
- Never modify an existing applied migration; create a new migration.
- Define foreign keys and indexes explicitly.
- Use transactions for multi-step operations.
- Avoid N+1 queries.
- Apply organization-level data isolation where required.
- Never use `knex migrate:rollback` or destructive operations on shared environments without explicit approval.

## Authentication and authorization

Implement:

- JWT access tokens.
- Refresh tokens with secure rotation and revocation.
- Role-based access control.
- Organization-level resource access restrictions.

Initial roles:

- `super_admin` — global access across organizations.
- `admin`
- `dispatcher`
- `customer`

`admin` is a company administrator restricted to their own organization. Only `super_admin`
has global scope and may create other global administrators. Keep company isolation for
all other roles and derive permissions from the current database role.

Public signup creates only a new organization and its first company `admin`, atomically with
the session. Do not accept client-selected roles or existing organization IDs in signup.
Other users are created through the authenticated user-management API.

Never trust an organization ID supplied by a client without checking authorization.

Store passwords using a secure password hashing algorithm.

Never log passwords, access tokens, refresh tokens, or API keys.

## Redis rules

Use Redis for:

- Caching selected GET endpoints.
- Caching external API responses.
- TTL-based expiration.
- Cache invalidation after relevant mutations.

Use namespaced cache keys.

Include organization context in cache keys when data is tenant-specific.

Do not use Redis as the source of truth for shipments.

## WebSocket rules

Use Socket.IO.

Clients may subscribe to shipment-specific rooms:

`shipment:{shipmentId}`

Authorize every subscription.

Emit events after successful database transactions.

Do not expose events to unauthorized organizations.

For critical event delivery, consider an outbox pattern when necessary.

## External integrations

Initial integrations:

- OpenRouteService for road routing.
- AeroDataBox for aviation information.

All external requests must:

- Use timeouts.
- Handle provider errors.
- Avoid exposing provider credentials.
- Normalize responses into internal DTOs.
- Use caching where appropriate.
- Be mockable in automated tests.

Do not assume flight status equals cargo delivery status.

Do not assume general road routing is suitable for heavy trucks.

## Logging and error handling

Use Pino for structured application logging.

Implement:

- Request logging.
- Centralized error middleware.
- Domain-specific errors.
- Graceful shutdown.
- Health and readiness endpoints.

Avoid logging sensitive data.

## Testing

Use Vitest and Supertest.

Cover:

- Business logic with unit tests.
- API endpoints with integration tests.
- Authentication and authorization.
- Shipment status transitions.
- Database operations.
- External API failures.
- Cache behavior.

Mock external services in automated tests.

Tests must not use DEV or PROD databases.

## Development workflow

For each new task:

1. Inspect relevant existing code and documentation.
2. Briefly explain the implementation approach.
3. Implement the smallest complete change.
4. Add or update tests.
5. Run type checking, relevant tests, and build.
6. Report files changed, verification results, and remaining limitations.

Do not claim tests passed unless they were actually executed.

Do not silently modify unrelated modules.

Do not create Git commits unless requested.

## Current project status

The project is in its initial infrastructure phase.

Expected existing implementation:

- Express.js application.
- TypeScript configuration.
- Environment configuration.
- `/health` endpoint.
- PostgreSQL and Redis Docker Compose services.
- Knex PostgreSQL connection.
- Redis client connection.

These components were planned and may have been implemented manually.

**Inspect the repository to determine the actual state. Do not assume that every planned component exists.**

## Next milestone

After verifying the existing infrastructure:

1. Improve environment configuration and validation.
2. Configure Knex migrations.
3. Design the initial PostgreSQL schema.
4. Implement organizations and users.
5. Implement authentication and authorization.
6. Implement the core shipments domain.

Do not implement all milestones in one change.
