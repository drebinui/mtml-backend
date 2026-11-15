#!/usr/bin/env bash
set -euo pipefail
set -f
umask 077

# This is trusted shell configuration: install root-owned with mode 600.
source "${MTMS_MONITOR_CONFIG:-/etc/mtms-monitor-prod/monitor.env}"
case "${MONITOR_ENABLED:-0}" in
  0) echo 'PROD monitoring is disabled.'; exit 0 ;;
  1) ;;
  *) echo 'MONITOR_ENABLED must be 0 or 1.' >&2; exit 2 ;;
esac
if [[ "${APP_ENV:-}" != prod ]]; then
  echo 'This monitoring profile requires APP_ENV=prod.' >&2
  exit 2
fi
DISK_MIN_FREE_PERCENT="${DISK_MIN_FREE_PERCENT:-15}"
DISK_MIN_FREE_MB="${DISK_MIN_FREE_MB:-1024}"
INODES_MIN_FREE_PERCENT="${INODES_MIN_FREE_PERCENT:-5}"
MEMORY_MIN_AVAILABLE_PERCENT="${MEMORY_MIN_AVAILABLE_PERCENT:-10}"
MEMORY_BAD_SAMPLES="${MEMORY_BAD_SAMPLES:-3}"
BACKUP_MAX_AGE_HOURS="${BACKUP_MAX_AGE_HOURS:-26}"
DISK_PATHS="${DISK_PATHS:-/ /var/lib/docker /var/backups}"
marker="${BACKUP_SUCCESS_MARKER:-}"
state_dir="${MTMS_MONITOR_STATE_DIR:-/var/lib/mtms-monitor-prod}"
if [[ "$marker" != /* || "$marker" == /opt/mtms-dev/* ]]; then
  echo 'Set BACKUP_SUCCESS_MARKER to an absolute PROD offsite-backup marker path.' >&2
  exit 2
fi

for setting in DISK_MIN_FREE_PERCENT INODES_MIN_FREE_PERCENT MEMORY_MIN_AVAILABLE_PERCENT; do
  value="${!setting}"
  if [[ ! "$value" =~ ^[1-9][0-9]?$ || "$value" -gt 99 ]]; then
    echo "Invalid monitoring threshold: $setting" >&2
    exit 2
  fi
done
for setting in DISK_MIN_FREE_MB MEMORY_BAD_SAMPLES BACKUP_MAX_AGE_HOURS; do
  value="${!setting}"
  if [[ ! "$value" =~ ^[1-9][0-9]{0,5}$ ]]; then
    echo "Invalid monitoring threshold: $setting" >&2
    exit 2
  fi
done
url_pattern='^https://(incidents|uptime)\.betterstack\.com/api/v1/heartbeat/[a-zA-Z0-9_-]+$'
for setting in DISK_HEARTBEAT_URL MEMORY_HEARTBEAT_URL BACKUP_HEARTBEAT_URL; do
  if [[ ! "${!setting:-}" =~ $url_pattern ]]; then
    echo "Configure a valid Better Stack heartbeat URL: $setting" >&2
    exit 2
  fi
done
export -n DISK_HEARTBEAT_URL MEMORY_HEARTBEAT_URL BACKUP_HEARTBEAT_URL endpoint
mkdir -p "$state_dir"
chmod 700 "$state_dir"
exec 9>"$state_dir/monitor.lock"
flock -n 9 || { echo 'Another monitoring check is running.' >&2; exit 1; }
overall=0
report() {
  local name="$1" healthy="$2" endpoint="$3"
  export -n endpoint
  if [[ "$healthy" != 1 ]]; then
    endpoint="$endpoint/fail"
    overall=1
  fi
  # Keep secret URLs out of process arguments, environment and error output.
  if ! printf 'url = "%s"\n' "$endpoint" | curl --config - --silent --fail \
    --connect-timeout 5 --max-time 10 --output /dev/null 2>/dev/null; then
    echo "Heartbeat delivery failed: $name" >&2
    overall=1
  fi
}

disk_ok=1
for path in $DISK_PATHS; do
  disk="$(df -Pk "$path" 2>/dev/null | awk 'NR==2 {gsub(/%/, "", $5); print $4, 100-$5}')" || disk=''
  inodes="$(df -Pi "$path" 2>/dev/null | awk 'NR==2 {gsub(/%/, "", $5); print 100-$5}')" || inodes=''
  if [[ "$disk" =~ ^[0-9]+[[:space:]][0-9]+$ && "$inodes" =~ ^[0-9]+$ ]]; then
    read -r free_kb free_percent <<< "$disk"
    free_mb="$((free_kb / 1024))"
    echo "disk path=$path free_mb=$free_mb free_percent=$free_percent inode_free_percent=$inodes"
    if (( free_mb < DISK_MIN_FREE_MB || free_percent < DISK_MIN_FREE_PERCENT || inodes < INODES_MIN_FREE_PERCENT )); then disk_ok=0; fi
  else
    echo "Cannot read disk metrics: $path" >&2
    disk_ok=0
  fi
done
report disk "$disk_ok" "$DISK_HEARTBEAT_URL"

available="$(awk '
  /^MemTotal:/ {total=$2}
  /^MemAvailable:/ {available=$2; found=1}
  END {if (!found || total <= 0) exit 1; print int(available*100/total)}
' "${MTMS_MEMINFO_FILE:-/proc/meminfo}" 2>/dev/null)" || available=''
memory_bad=0
if [[ -f "$state_dir/memory-bad-count" ]]; then
  read -r memory_bad < "$state_dir/memory-bad-count" || memory_bad=0
fi
[[ "$memory_bad" =~ ^[0-9]{1,6}$ ]] || memory_bad=0
memory_bad="$((10#$memory_bad))"
memory_ok=1
if [[ ! "$available" =~ ^[0-9]+$ ]]; then
  echo 'Cannot read memory metrics.' >&2
  memory_ok=0
elif (( available < MEMORY_MIN_AVAILABLE_PERCENT )); then
  memory_bad="$((memory_bad + 1))"
  if (( memory_bad >= MEMORY_BAD_SAMPLES )); then memory_bad="$MEMORY_BAD_SAMPLES"; memory_ok=0; fi
else
  memory_bad=0
fi
printf '%s\n' "$memory_bad" > "$state_dir/memory-bad-count"
echo "memory available_percent=${available:-unknown} consecutive_low_samples=$memory_bad"
report memory "$memory_ok" "$MEMORY_HEARTBEAT_URL"

backup_ok=0
if [[ -f "$marker" && ! -L "$marker" ]] && \
  [[ "$(cat "$marker" 2>/dev/null)" == $'APP_ENV=prod\nBACKUP_STORAGE=offsite' ]]; then
  modified="$(stat -c %Y "$marker" 2>/dev/null)" || modified=''
  now="$(date +%s)"
  if [[ "$modified" =~ ^[0-9]+$ ]]; then
    age="$((now - modified))"
    echo "prod_offsite_backup age_seconds=$age"
    if (( age >= 0 && age <= BACKUP_MAX_AGE_HOURS * 3600 )); then backup_ok=1; fi
  fi
else
  echo 'prod_offsite_backup has no valid confirmed completion marker.'
fi
report prod-offsite-backup "$backup_ok" "$BACKUP_HEARTBEAT_URL"
exit "$overall"
