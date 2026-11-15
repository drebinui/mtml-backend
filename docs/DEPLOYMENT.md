# Manual DEV deployment without a domain

This runbook targets one Linux VPS with Docker Engine and the Compose plugin, at least
4 GB RAM, and working SSH key access for a sudo-enabled administrator. It uses the
standalone `compose.dev.yaml`; never merge it with the LOCAL `compose.yaml`.
No commands here deploy to PROD.

The backend binds only to host `127.0.0.1:3000`. PostgreSQL 18 and Redis 8 have no
published ports and share an internal Docker network with the backend. Only the backend
also joins a network with outbound connectivity. No application port needs to be opened
in UFW or the Hetzner firewall. Docker-published ports can bypass UFW; keep this loopback
binding until an HTTPS reverse proxy is configured.

## 1. Publish an application image

After the reviewed changes are pushed to `main`, CI runs lint, typecheck, tests, application
build and Docker build, then publishes the checked image to GHCR. Open the successful
workflow run's Summary and copy its `BACKEND_IMAGE=ghcr.io/...@sha256:...` value.
See `CI.md` for package permissions and troubleshooting. No server credentials are needed
by CI; deployment remains manual. Build images outside the 4 GB VPS.

For a private GitHub repository, use a private GHCR package. Private repository visibility
alone does not establish the visibility of an existing package: inspect its settings.
The publisher needs package write access; the server only needs package read access.
CI uses the workflow's `GITHUB_TOKEN` with `packages: write`.
Do not give the server source-repository write access or a publisher token.

For an exceptional manual publication from a trusted checkout, run lint, typecheck,
tests and build first (only dedicated test databases, never DEV), then authenticate to
GHCR as the publisher. Example on the developer machine:

```bash
docker buildx build --platform linux/amd64 --target runtime \
  --label org.opencontainers.image.source=https://github.com/OWNER/REPOSITORY \
  --tag ghcr.io/owner/repository:sha-COMMIT_SHA --push .
```

Replace all placeholders; GHCR image paths must be lowercase. The platform above targets
an x86_64 VPS. Check `uname -m` on the server; use `linux/arm64` for an aarch64 VPS.
Record the pushed manifest digest and deploy `ghcr.io/owner/repository@sha256:DIGEST`,
not a mutable `latest` tag. Promote this same tested digest if PROD is later approved.

See [GHCR authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

## 2. Copy deployment files

On the server, create the directory if it does not already exist (replace the user/group
if different):

```bash
sudo install -d -m 750 -o andrei -g andrei /opt/mtms-dev
```

From the repository root on the Mac:

```bash
scp -i ~/.ssh/mtms_dev_ed25519 compose.dev.yaml .env.dev.example \
  andrei@SERVER_IP:/opt/mtms-dev/
```

The server needs these deployment files and a published image, not a clone of the private
repository or the source code.

## 3. Configure secrets on the server

```bash
cd /opt/mtms-dev
umask 077
cp -n .env.dev.example .env.dev
chmod 600 .env.dev
nano .env.dev
```

Set `BACKEND_IMAGE` to the recorded GHCR digest. Generate three independent secrets
by running `openssl rand -hex 32` three times on the server and enter them as
`POSTGRES_PASSWORD`, `REDIS_PASSWORD` and `JWT_ACCESS_SECRET`. Never paste them into chat,
commit them, pass them as build arguments, or copy LOCAL credentials.
Use hexadecimal database/cache passwords to avoid URL encoding and Compose interpolation
problems. The runtime receives only its selected settings, not every variable in the file.

`NODE_ENV=production` and `APP_ENV=dev` are fixed in Compose. Changing APP_ENV to LOCAL
to bypass security checks is not part of this deployment.

For private pulls, create an expiring GitHub personal access token (classic) with
`read:packages` and access to the package (authorize organization SSO if required).
Run on the server in Bash; enter the token at the hidden prompt:

```bash
read -r -p 'GitHub username: ' ghcr_user
read -r -s -p 'GHCR read token: ' ghcr_token
printf '\n'
printf '%s' "$ghcr_token" | sudo docker login ghcr.io --username "$ghcr_user" --password-stdin
unset ghcr_token ghcr_user
```

Docker stores the login for the sudo/root Docker client; treat its credential file as a
secret. Keep the token out of `.env.dev`. Rotate it at expiration. Use `sudo docker logout
ghcr.io` to remove the stored login, then authenticate again before the next private pull.

## 4. Start dependencies, migrate, start the backend

Define this helper in each new server shell; it selects the deployment directory and
explicit DEV configuration so LOCAL files are never merged:

```bash
dc() {
  (cd /opt/mtms-dev && sudo docker compose --env-file .env.dev -f compose.dev.yaml "$@")
}
```

```bash
dc config --quiet
dc pull
dc up -d --wait --wait-timeout 120 postgres redis
dc run --rm --no-deps backend node dist/database/cli.js status
dc run --rm --no-deps backend node dist/database/cli.js latest
dc up -d --wait --wait-timeout 120 backend
dc ps
curl --fail http://127.0.0.1:3000/health
curl --fail http://127.0.0.1:3000/ready
```

Stop on any failure. Both HTTP checks should return 200. Inspect failures with
`dc logs --tail 100 backend postgres redis`; do not share secrets or auth responses.
Use `config --quiet` rather than printing the rendered configuration, which contains
credentials. Migrations run explicitly from the same image; they are never in the entrypoint.

The PostgreSQL role in this initial DEV setup is also the migration/database owner and
is a PostgreSQL superuser created by the image. This is a DEV simplification: split runtime,
migration and backup permissions before PROD. Changing `POSTGRES_PASSWORD` in the env file
does not change credentials in an existing PostgreSQL volume; coordinate database password
rotation with the application connection settings.

## 5. Access the API from the Mac

Run in a separate Mac terminal and keep it open:

```bash
ssh -i ~/.ssh/mtms_dev_ed25519 -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:3001:127.0.0.1:3000 andrei@SERVER_IP
```

Then in another Mac terminal:

```bash
curl --fail http://localhost:3001/health
curl --fail http://localhost:3001/ready
```

The SSH tunnel encrypts network traffic; HTTP exists only at its loopback endpoints.
It also forwards Socket.IO at the same address. In DEV, refresh cookies remain `Secure`.
Loopback HTTP cookie handling varies between clients: do not disable Secure cookies to
make a client work. Use a client supporting Secure cookies on localhost or defer full
refresh/logout browser verification until HTTPS. Login/signup access tokens can be used
to check protected REST endpoints. See `AUTH.md` for the signup payload: it creates a
company admin, never a global administrator. LOCAL bootstrap cannot provision DEV.

## 6. Operations and subsequent releases

Logs use bounded json-file rotation (three 10 MB files per container). Memory limits are
1 GB each for backend and PostgreSQL, 384 MB for Redis. Redis's dataset limit is 192 MB
with `allkeys-lru`; these are initial DEV limits, not load-tested capacity guarantees.
Check `sudo docker stats --no-stream`, `free -h`, `df -h` and service logs after startup.
Readiness checks PostgreSQL and Redis; a Docker unhealthy state does not automatically
restart a container. Restart policies handle process exits. Monitoring remains separate.

Volumes survive container recreation. Never use `down -v`, `volume prune`, automatic
migration rollback, or other destructive commands on this shared environment.

Before valuable data or schema updates, configure encrypted off-server PostgreSQL backups
and test restoration to a separate database. Volumes and Redis AOF are not database backups.
See [`BACKUPS.md`](BACKUPS.md) for manual encrypted backups to the Mac and an isolated
restore rehearsal. Actual remote backup and restore verification remain operator steps.

For a subsequent release, save the previous image digest securely, take and verify a backup,
edit `BACKEND_IMAGE`, then run `dc pull backend`. Review migration compatibility. For this
single-instance DEV, use a maintenance window: `dc stop backend`, run the migration command
above, then `dc up -d --wait --wait-timeout 120 backend` and repeat health/readiness/API checks.
Run only one deployment at a time. An image rollback is safe only if the database schema
remains compatible; otherwise use a reviewed forward fix or explicit restore procedure.
Infrastructure image upgrades require separate review and a backup, not an incidental
`dc pull` of every service during each application update.

## Next steps

Verify the first CI image publication, then add domain/DNS and Caddy HTTPS. When adding Caddy,
review Express proxy trust, client IP rate limiting and secure cookie behavior. Preserve
database/cache network isolation. Add off-server backups, restore drills and monitoring
before treating DEV as durable. This configuration is a private DEV preparation stage,
not a public HTTPS deployment or an approved PROD deployment.
