# Application lifecycle

## Startup

`src/server.ts` composes the HTTP server, dependencies and lifecycle manager.
Process signal and fatal-error handlers are installed before startup begins.

PostgreSQL `SELECT 1` and Redis connection plus `PING` run before opening the HTTP port.
Redis must return `PONG`. Dependency failures, unexpected Redis replies and HTTP bind errors
are logged and initiate cleanup with exit code 1. Migrations are never run during startup.

`STARTUP_TIMEOUT_MS` bounds the entire startup sequence, including HTTP binding
(default 15000 milliseconds). On timeout, cleanup runs under its separate shutdown deadline.
Late dependency completions cannot open the HTTP port after shutdown has begun.

`REDIS_CONNECTION_TIMEOUT_MS` bounds an individual Redis connection attempt (default 5000).
The startup deadline also bounds reconnect attempts and the initial PING. Redis may reconnect
after a runtime connection loss, but offline command queuing is disabled so commands fail
rather than waiting indefinitely for connectivity.

## Shutdown

SIGTERM and SIGINT initiate one shared shutdown operation, including during startup.
Repeated signals do not start duplicate cleanup operations. Fatal exceptions, unhandled
promise rejections and runtime HTTP server errors use the same cleanup with exit code 1.

1. Stop accepting HTTP connections, close idle keep-alive connections and disconnect Socket.IO clients.
2. Allow active HTTP requests and pending socket authorization checks to finish while PostgreSQL and Redis remain available.
3. Close Redis and destroy the PostgreSQL pool independently, so failure in one does not skip the other.
4. Flush Pino output and exit with code 0 for a clean signal-driven shutdown.

The entire sequence has a `SHUTDOWN_TIMEOUT_MS` deadline (default 10000 milliseconds).
On timeout, remaining HTTP sockets and Redis connections are force-closed and the process
exits with code 1, releasing any remaining OS/database connections. Cleanup failures also
produce exit code 1. Forced termination cannot guarantee completion of in-flight work.

A connected Redis client drains queued work with `close()`. A client still connecting or
reconnecting is destroyed instead of waiting for its connection retry loop.

Set Docker's stop timeout above `SHUTDOWN_TIMEOUT_MS`. Compose currently allows 30 seconds;
if the application timeout is increased, adjust the container timeout as well.
The `/ready` endpoint checks the lifecycle state and current dependency availability.
See `DIAGNOSTICS.md` for liveness and readiness behavior.
