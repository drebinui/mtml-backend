# Docker

## Local infrastructure

```bash
docker compose up -d --wait
docker compose ps
```

Node.js normally runs on macOS with `npm run dev`.
PostgreSQL 18 is exposed on `127.0.0.1:5433`; Redis 8 on `127.0.0.1:6379`.
These containers use local-only development credentials and must not be deployed as production infrastructure.

PostgreSQL data is stored in the named `postgres_data` volume at `/var/lib/postgresql`
(the PostgreSQL 18 image layout). Redis uses `redis_data` at `/data` with AOF persistence.
Healthchecks use `pg_isready` and `redis-cli ping`.
Redis's default AOF fsync policy is `everysec`; abrupt host failure can lose recent writes.

Restarting or recreating containers preserves these volumes. `docker compose down`
also preserves them. `docker compose down -v` deletes them and must not be used to restart services.
Volumes do not replace database backups.

## Backend image

```bash
docker build --target runtime -t mtms-backend:local .
docker compose --env-file .env.local --profile backend up -d --build --wait
curl http://127.0.0.1:3001/health
```

The backend profile is an optional local container check. It uses Compose service names
`postgres:5432` and `redis:6379`, not macOS loopback addresses. Its `APP_ENV=dev`
exercises container configuration locally and does not deploy to a remote DEV environment.
Without the profile, Compose starts only the database and Redis.
The HTTP server requires `JWT_ACCESS_SECRET`; configure it in `.env.local` for this local
profile check. Compose receives it through `--env-file`; the file is not copied into the image.
The Docker smoke test injects a separate random test secret automatically.

After building `mtms-backend:local`, run `npm run test:docker` to verify the image
and persistence. This creates an isolated, randomly named Compose project without
host ports, writes probe data, recreates containers and verifies the data remains.
It also checks HTTP health, non-root execution, runtime contents and migration startup.
The test removes only its own containers and volumes when finished.

The multi-stage Node.js 24 image runs typechecking, unit tests and compilation during build.
Database integration tests run separately against a dedicated test database.
The final image contains compiled code and production dependencies, runs as the unprivileged
`node` user, and starts Node directly so it receives termination signals.
The healthcheck calls `/health` on the configured internal `PORT` (default 3000).
It checks HTTP liveness. Use `/ready` for load-balancer/orchestrator readiness;
dependency outages return 503 there while `/health` remains 200. See `DIAGNOSTICS.md`.

The Docker context allows only source, tests and build inputs, including the secret-free
`.env.example` needed by configuration tests in the build stage. Actual environment files,
Git history, local dependencies and credentials are excluded. Runtime configuration
must be injected when starting a container.

## DEV and PROD

For the standalone private DEV Compose setup without a domain, see
[`DEPLOYMENT.md`](DEPLOYMENT.md). It binds the API to loopback and uses an SSH tunnel.

Build and tag an image once, validate it in DEV, then promote the same image digest to PROD.
Use `NODE_ENV=production` in both environments and set `APP_ENV=dev` or `APP_ENV=prod`.
Provide independent `DATABASE_URL`, `REDIS_URL`, `JWT_ACCESS_SECRET` and other required settings through
the hosting platform or secret manager. No secrets belong in Docker build arguments or images.
The image defaults to `APP_ENV=dev`; PROD must set its environment explicitly.

For example, on a configured DEV host with a protected environment file:

```bash
docker run -d --name mtms-backend --init --restart unless-stopped \
  --stop-timeout 30 --env-file /secure/mtms/dev.env \
  -e NODE_ENV=production -e APP_ENV=dev \
  -p 127.0.0.1:3000:3000 mtms-backend:local
```

Database and Redis addresses must be reachable from the container.
Expose HTTP through the hosting platform's HTTPS reverse proxy.
Remote infrastructure, HTTPS, backups and credentials are configured after choosing hosting.
PROD deployment requires explicit approval.

Migrations are a separate step, never part of the image entrypoint:

```bash
docker run --rm --env-file /secure/mtms/dev.env \
  -e NODE_ENV=production -e APP_ENV=dev \
  mtms-backend:local node dist/database/cli.js latest
```

Use the same image and network access as the backend. See `DATABASE.md` for migration rules.
