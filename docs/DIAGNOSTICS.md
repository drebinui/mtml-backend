# Diagnostics

Diagnostics are infrastructure endpoints outside the `/api/v1` business API prefix.
Both return JSON, include `X-Request-Id` and send `Cache-Control: no-store`.
They do not require authentication or expose connection strings, credentials or provider errors.

## GET /health — liveness

Returns HTTP 200 when the HTTP application can respond:

```json
{ "status": "ok", "service": "mtms-backend", "timestamp": "2026-11-14T12:00:00.000Z" }
```

This endpoint does not access PostgreSQL or Redis. It remains successful during a dependency
outage. Docker's image healthcheck uses `/health`.

## GET /ready — readiness

Returns HTTP 200 only when the lifecycle state is `running`, PostgreSQL `SELECT 1`
succeeds and Redis `PING` returns `PONG`:

```json
{ "status": "ready", "service": "mtms-backend", "timestamp": "2026-11-14T12:00:00.000Z" }
```

Unavailability, timeout, startup and shutdown return HTTP 503 using the common error contract:

```json
{
  "error": {
    "code": "SERVICE_UNAVAILABLE",
    "message": "Service is not ready",
    "requestId": "6f341381-36ef-46fd-9135-18128e4dc9c5"
  }
}
```

Startup does not open the HTTP port until the initial dependency checks pass. During shutdown,
the listener is closed; any already-active readiness request rechecks lifecycle state before
reporting success. A dependency outage does not terminate the process. Once dependencies recover,
the next completed successful probe restores HTTP 200.

`READINESS_TIMEOUT_MS` limits readiness waiting (default 2000 milliseconds). Configure the
external probe timeout above this value. Checks run concurrently and overlapping requests
share one probe. After a timeout, 503 remains shared until the underlying operations finish,
preventing repeated probes from building up hung database/cache operations. Database and Redis
timeouts continue to apply independently. Readiness checks do not connect a second Redis client
or mutate application data.

Redis is currently required for startup and readiness, even though its planned business role
is caching. Making it optional requires a separate change to that policy and fallback handling.
Readiness checks establish connectivity, not schema migration compatibility or external API health.

The application factory without injected dependencies intentionally returns 503 for `/ready`;
`src/server.ts` supplies the real checks. Importing `src/app.ts` never connects to services.

Use `/ready` to decide whether a load balancer should route traffic. The endpoint alone does
not configure traffic routing or reject all business requests; configure probes in hosting.
Future external HTTPS/email monitoring for PROD frontend/API and the independent host
timer are documented in [`MONITORING.md`](MONITORING.md). DEV checks remain manual.
