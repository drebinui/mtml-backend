#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "$(id -u)" != 0 ]]; then
  echo 'Run with sudo on the DEV server.' >&2
  exit 2
fi
digest_pattern='^ghcr\.io/[a-z0-9][a-z0-9._/-]*@sha256:[a-f0-9]{64}$'
if [[ "$#" != 0 ]]; then
  echo 'Usage: sudo mtms-deploy' >&2
  exit 2
fi
deploy_dir="${MTMS_DEPLOY_DIR:-/opt/mtms-dev}"
backup_root="${MTMS_DEPLOY_BACKUP_DIR:-/var/backups/mtms-dev}"
cd "$deploy_dir"
for file in .env.dev compose.dev.yaml compose.https.yaml Caddyfile; do
  if [[ ! -s "$file" ]]; then
    echo "Required deployment file is missing or empty: $file" >&2
    exit 1
  fi
done
exec 9>.deploy.lock
flock -n 9 || { echo 'Another DEV deployment is already running.' >&2; exit 1; }

old_image="$(awk '
  /^[[:space:]]*BACKEND_IMAGE[[:space:]]*=/ {
    count++; sub(/^[^=]*=[[:space:]]*/, ""); sub(/[[:space:]]*$/, ""); value=$0;
  }
  END { if (count != 1) exit 1; print value; }
' .env.dev)" || { echo 'Expected exactly one BACKEND_IMAGE entry in .env.dev.' >&2; exit 1; }
if [[ ! "$old_image" =~ $digest_pattern ]]; then
  echo 'BACKEND_IMAGE in .env.dev must contain an unquoted GHCR digest reference.' >&2
  exit 1
fi
image="$old_image"
dc() {
  BACKEND_IMAGE="$image" docker compose --env-file .env.dev \
    -f compose.dev.yaml -f compose.https.yaml "$@"
}
dc config --quiet
dc ps --status running --services | grep -qx backend || {
  echo 'Backend is not running. Resolve its state before deploying.' >&2
  exit 1
}
repository="${old_image%@sha256:*}"
echo 'Finding the latest published DEV image.'
# Use Node from the already installed backend image to parse registry JSON.
# No host Node.js installation is required, and the parser gets no network or volumes.
digest="$(docker buildx imagetools inspect --format '{{json .Manifest}}' "${repository}:dev" \
  | docker run --rm -i --network none --pull never "$old_image" \
      node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).digest')"
if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo 'Could not resolve the DEV image digest. Wait for successful CI publication.' >&2
  exit 1
fi
new_image="${repository}@${digest}"
if [[ "$new_image" == "$old_image" ]]; then
  dc exec -T backend node -e \
    "fetch('http://127.0.0.1:3000/ready', { signal: AbortSignal.timeout(5000) }).then(r => process.exit(r.status === 200 ? 0 : 1)).catch(() => process.exit(1))"
  echo 'DEV is already up to date and ready.'
  exit 0
fi
image="$new_image"
echo 'Downloading the requested DEV image.'
dc config --quiet
dc pull backend

mkdir -p "$backup_root"
chmod 700 "$backup_root"
backup_dir="$(mktemp -d "$backup_root/deploy-$(date -u +%Y%m%dT%H%M%SZ).XXXXXX")"
cp .env.dev compose.dev.yaml compose.https.yaml Caddyfile "$backup_dir/"
printf '%s\n' "$new_image" > "$backup_dir/requested-image.txt"
env_tmp=''
backend_stopped=0
migration_started=0
cleanup() {
  status=$?
  trap - EXIT
  if [[ -n "$env_tmp" ]]; then rm -f -- "$env_tmp"; fi
  if [[ "$status" != 0 && "$backend_stopped" == 1 ]]; then
    if [[ "$migration_started" == 0 ]]; then
      echo 'Deployment failed before migrations; restarting the previous image.' >&2
      image="$old_image"
      dc up -d --no-deps --wait --wait-timeout 120 backend || true
    else
      dc stop backend || true
      echo 'Deployment failed after migrations began. Backend is stopped for manual recovery.' >&2
      echo 'No database rollback or old-image restart was attempted.' >&2
    fi
    echo "Private before-state and requested image: $backup_dir" >&2
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Prepare an atomic env update while preserving its original owner; never source secrets.
env_tmp="$(mktemp "$deploy_dir/.env.dev.deploy.XXXXXX")"
awk -v replacement="$new_image" '
  /^[[:space:]]*BACKEND_IMAGE[[:space:]]*=/ { print "BACKEND_IMAGE=" replacement; next; }
  { print; }
' .env.dev > "$env_tmp"
chown --reference=.env.dev "$env_tmp"
chmod 600 "$env_tmp"

backend_stopped=1
dc stop backend
echo 'Saving the current database and verifying the archive.'
dc exec -T postgres pg_dump -U mtms_dev -d mtms_dev -Fc > "$backup_dir/database.dump"
test -s "$backup_dir/database.dump"
dc exec -T postgres pg_restore --list < "$backup_dir/database.dump" > /dev/null
touch "$backup_dir/backup-complete"

echo 'Applying reviewed migrations from the requested image.'
migration_started=1
dc run --rm --no-deps backend node dist/database/cli.js latest
echo 'Starting the new backend and waiting for readiness.'
dc up -d --no-deps --wait --wait-timeout 120 backend
mv -f -- "$env_tmp" .env.dev
env_tmp=''
backend_stopped=0
printf 'DEV deployment completed: %s\n' "$new_image"
printf 'Previous configuration and database backup: %s\n' "$backup_dir"
