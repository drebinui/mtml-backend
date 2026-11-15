#!/usr/bin/env bash
set -euo pipefail
umask 077

if [[ "$(uname -s)" != Darwin ]]; then
  echo 'Run this script on the Mac, not on the DEV server.' >&2
  exit 2
fi
target="${MTMS_SSH_TARGET:-andrei@2.29.195.177}"
key="${MTMS_SSH_KEY:-$HOME/.ssh/mtms_dev_ed25519}"
destination="${MTMS_BACKUP_DIR:-$HOME/MTMS-Backups}"
if [[ ! -f "$key" || ! -r "$key" ]]; then
  printf 'SSH private key is missing or unreadable: %s\n' "$key" >&2
  echo 'Set MTMS_SSH_KEY to the private key used for your server connection.' >&2
  exit 1
fi
printf 'Starting DEV backup from %s\n' "$target"
id="$(uuidgen | tr '[:upper:]' '[:lower:]')"
if [[ ! "$id" =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]]; then
  echo 'Could not generate a safe export identifier.' >&2
  exit 1
fi
remote_dir="/var/tmp/mtms-dev-export-$id"
work="$(mktemp -d "${TMPDIR:-/tmp}/mtms-mac-backup.XXXXXX")"
ssh_options=(-i "$key" -o ControlMaster=auto -o "ControlPath=$work/s" -o ControlPersist=60)
remote_started=0
cleanup() {
  if [[ "$remote_started" == 1 ]]; then
    if ! ssh "${ssh_options[@]}" -o BatchMode=yes "$target" "rm -rf -- '$remote_dir'"; then
      echo "Could not remove temporary server export: $remote_dir" >&2
    fi
  fi
  ssh "${ssh_options[@]}" -o BatchMode=yes -O exit "$target" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

remote_started=1
echo 'Connecting to the DEV server; SSH or sudo may request a password.'
ssh "${ssh_options[@]}" -t "$target" "sudo /usr/local/sbin/mtms-dev-export '$id'"
echo 'Downloading the database and configuration export.'
scp "${ssh_options[@]}" "$target:$remote_dir/backup.tar" "$work/backup.tar"
mkdir -m 700 "$work/payload"
tar -xf "$work/backup.tar" -C "$work/payload" \
  database.dump .env.dev compose.dev.yaml Caddyfile compose.https.yaml created-at.txt SHA256SUMS
(cd "$work/payload" && shasum -a 256 -c SHA256SUMS)

mkdir -p "$destination"
chmod 700 "$destination"
echo 'Choose an encryption password and save it in your password manager.'
hdiutil create -srcfolder "$work/payload" -format UDZO -encryption AES-256 \
  -volname MTMS-DEV-Backup "$work/backup.dmg"
hdiutil verify "$work/backup.dmg"
final="$destination/mtms-dev-$(date -u +%Y%m%dT%H%M%SZ)-$id.dmg"
mv "$work/backup.dmg" "$final"
echo "Encrypted DEV backup saved: $final"
# No automatic expiry: delete old images only after checking newer copies can restore.
