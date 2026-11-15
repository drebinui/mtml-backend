# Manual DEV deployment

This runbook targets one Linux VPS with Docker Engine and the Compose plugin, at least
4 GB RAM, and working SSH key access for a sudo-enabled administrator. It uses the
standalone `compose.dev.yaml`; never merge it with the LOCAL `compose.yaml`.
No commands here deploy to PROD.
Sections 1–6 describe the initial loopback-only deployment. For the current public DEV
domain, apply the HTTPS/proxy section below and use both DEV Compose files.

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

For public DEV access, apply the HTTPS/proxy configuration below. Preserve database/cache
network isolation, run the manual off-server backups and restore drills, and add monitoring.
Automated deployment and PROD hosting remain separate work.
Automated monitoring is deferred to PROD; DEV continues with manual endpoint/resource
checks and Mac backups. The future production-only setup, including frontend/API checks,
host heartbeats and offsite backup freshness, is in [`MONITORING.md`](MONITORING.md).
Do not apply its PROD installation/activation commands to this DEV server.

## HTTPS and trusted proxy configuration

Use `compose.https.yaml` together with `compose.dev.yaml`. Its Caddy service accepts public
HTTP/HTTPS and shares a dedicated `proxy` network with the backend. Caddy is fixed at
`172.30.88.2`, the backend at `172.30.88.3`, in `172.30.88.0/29`. Caddy is not connected to
the database network. Only its exact IP is in the backend's `TRUST_PROXY_IPS` allowlist.
The network permits outbound traffic for certificate issuance. Existing backend outbound
and database networks are preserved. The host API port remains loopback-only for SSH access.

`TRUST_PROXY_IPS` is an optional comma-separated list of literal IPv4/IPv6 addresses, up to
16 entries. Empty/missing trusts no proxies. Boolean values, hop counts, hostnames, broad
subnets and Express shorthand names are rejected. Configure it before request middleware.
Express accepts forwarded client/protocol/host metadata only from the configured peer.
Caddy's standard reverse proxy behavior replaces untrusted incoming forwarded metadata.
An SSH/direct request to the loopback backend cannot spoof its IP using these headers.
Do not put a CDN in front without separately reviewing that additional trust boundary.

To upgrade an existing HTTPS DEV deployment:

1. Make a current backup using the installed exporter/Mac script before changing files.
   Record the existing image digest. Privately preserve the existing Compose files,
   Caddyfile and env file for rollback.
2. Commit/push the application changes and wait for CI/GHCR publication. Use the resulting
   digest, never a mutable tag. No database migration is required for this change.
3. Copy `Caddyfile`, `compose.https.yaml` and `ops/backup/mtms-dev-export.sh` to
   `/opt/mtms-dev/` on the server. Keep the existing `.env.dev` and volumes.
4. Edit `.env.dev`: set the new `BACKEND_IMAGE` digest and add
   `DEV_API_DOMAIN=api.dev.mtmls.online` (or the actual DEV hostname, without a scheme).
5. Check existing Docker subnets before creating the proxy network:

   ```bash
   sudo docker network inspect $(sudo docker network ls -q) \
     --format '{{.Name}} {{range .IPAM.Config}}{{.Subnet}} {{end}}'
   ```

   If `172.30.88.0/29` overlaps an existing network, choose an unused private subnet and
   adjust its subnet, Caddy/backend static IPs and `TRUST_PROXY_IPS` together. Do not delete
   existing data networks to resolve an overlap.
6. In `/opt/mtms-dev`, define the HTTPS helper and apply the new configuration:

   ```bash
   dc() {
     sudo docker compose --env-file .env.dev -f compose.dev.yaml -f compose.https.yaml "$@"
   }
   dc config --quiet
   dc pull backend
   dc up -d --wait --wait-timeout 120 backend caddy
   ```

   Updating networks recreates backend/Caddy and briefly interrupts HTTP and sockets.
   Use both Compose files for future backend updates so the trust/network settings persist.
   Preserve the same Compose project name and Caddy volumes to retain existing certificates.
7. Update the root-owned exporter:

   ```bash
   sudo install -o root -g root -m 700 /opt/mtms-dev/mtms-dev-export.sh /usr/local/sbin/mtms-dev-export
   ```

   On the Mac, use the updated `backup-to-mac.sh`. New images include both HTTPS files
   and their checksums. Old backups remain usable for their original pre-HTTPS contents.
8. Verify `https://api.dev.mtmls.online/health` and `/ready`, then login/refresh and Socket.IO.
   The proxy/rate-limit tests cover distinct clients and forged forwarded headers without
   adding a public IP-debug endpoint. Create a fresh backup and check that both HTTPS files
   exist and all checksums verify in the mounted image.

For rollback, restore the recorded backend image and previous HTTPS files/settings, then
apply both Compose files again. Leave volumes intact. A standalone `compose.dev.yaml`
startup intentionally trusts no proxies, so do not use it alone for an HTTPS update.

## Single-command application updates

Once the DEV stack is running, install `ops/deploy/mtms-deploy.sh` once. From the Mac:

```bash
scp -i ~/.ssh/basic_ed25519 ops/deploy/mtms-deploy.sh andrei@2.29.195.177:/opt/mtms-dev/
```

On the server:

```bash
sudo install -o root -g root -m 750 /opt/mtms-dev/mtms-deploy.sh /usr/local/sbin/mtms-deploy
```

For each release, wait for successful CI publication and execute on the server:

```bash
sudo mtms-deploy
```

No arguments or env-file edits are required. CI publishes the checked image as `:dev`.
The command resolves that tag once to an immutable digest and deploys exactly that digest,
even if CI updates the tag during deployment. The existing `.env.dev` identifies the
repository and current image through its single unquoted `BACKEND_IMAGE` digest entry.
Root Docker must already have GHCR read access and the Buildx plugin. JSON is parsed with
Node.js in a network-isolated container from the installed backend image; no host Node.js
installation is needed. A missing tag, registry error or failed pull happens before downtime.
If the selected digest is already current, only readiness is checked and nothing restarts.
This is a DEV-only command, not a production deployment mechanism.

The script takes an exclusive deployment lock, validates both Compose files, resolves the
DEV channel and pulls the pinned image. It briefly stops the backend and saves a full database dump plus `.env.dev`,
both Compose files and `Caddyfile` in a root-only directory under `/var/backups/mtms-dev/`.
It checks the archive listing before marking the backup complete. It then runs reviewed
Knex migrations from the requested image, starts that image and waits for the readiness
healthcheck. Only after successful startup does it atomically update `BACKEND_IMAGE` in
`.env.dev`, preserving the file owner and restricting permissions to 600. A new server
shell or manually editing the digest is no longer required for ordinary releases.

Review migrations before deploying: this command runs Knex `latest` on every release;
with no pending migrations, that step changes nothing. There is no automatic database restore or migration
rollback. If dump/validation fails before migrations, it attempts to restart the original
image. If migrations or new-image readiness fail, it leaves the backend stopped for manual
recovery and reports the saved before-state path. The env file still identifies the previous
image in that case; do not start it blindly against a possibly changed schema. Use the
saved requested-image reference to investigate or deploy a reviewed forward fix.

PostgreSQL, Redis, Caddy, volumes and deployment files are not upgraded by this command.
Copy infrastructure/script changes separately. Avoid editing deployment files or running
manual migrations during an update. No backups/images are deleted automatically; monitor
disk space and retain/remove older local copies deliberately. These server-side dumps do
not replace the off-server encrypted Mac backups or restore rehearsals in `BACKUPS.md`.
