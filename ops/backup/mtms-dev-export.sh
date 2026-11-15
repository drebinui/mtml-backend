#!/usr/bin/env bash
set -euo pipefail
umask 077

# Invoked with sudo on the DEV server; export only this deployment.
if [[ ! "${1:-}" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]]; then
  echo 'Expected a lowercase UUID export identifier.' >&2
  exit 2
fi
: "${SUDO_UID:?Run this script with sudo}"
: "${SUDO_GID:?Run this script with sudo}"
deploy_dir="${MTMS_DEPLOY_DIR:-/opt/mtms-dev}"
export_dir="${MTMS_EXPORT_ROOT:-/var/tmp}/mtms-dev-export-$1"
# Refuse collisions or pre-existing symlinks; cleanup is armed only after creation.
mkdir -m 700 "$export_dir"
trap 'rm -rf -- "$export_dir"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir -m 700 "$export_dir/payload"
payload="$export_dir/payload"

cd "$deploy_dir"
for file in .env.dev compose.dev.yaml Caddyfile compose.https.yaml; do
  if [[ ! -s "$file" ]]; then
    echo "Required DEV backup file is missing or empty: $file" >&2
    exit 1
  fi
done
compose=(docker compose --env-file .env.dev -f compose.dev.yaml)
date -u +%FT%TZ > "$payload/created-at.txt"
"${compose[@]}" exec -T postgres pg_dump -U mtms_dev -d mtms_dev -Fc \
  > "$payload/database.dump"
test -s "$payload/database.dump"
"${compose[@]}" exec -T postgres pg_restore --list < "$payload/database.dump" > /dev/null
cp .env.dev compose.dev.yaml Caddyfile compose.https.yaml "$payload/"
(
  cd "$payload"
  sha256sum database.dump .env.dev compose.dev.yaml Caddyfile compose.https.yaml created-at.txt > SHA256SUMS
  tar -cf "$export_dir/backup.tar" database.dump .env.dev compose.dev.yaml Caddyfile compose.https.yaml created-at.txt SHA256SUMS
)
rm -rf -- "$payload"
chown "$SUDO_UID:$SUDO_GID" "$export_dir/backup.tar" "$export_dir"
trap - EXIT
echo 'DEV export ready for SSH download.'
