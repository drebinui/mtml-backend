# Future PROD monitoring and email alerts

Monitoring is reserved for PROD. DEV continues to use manual checks and encrypted Mac
backups. These files are preparation only: no PROD host, provider account resources,
production backup job, timer or alerts have been configured. Do not run the installation
or activation commands on the existing DEV server.

Use Better Stack Uptime outside the hosting provider for frontend/API checks and email
notifications. A Linux host timer reports disk, memory and offsite-backup freshness through
three secret heartbeats. Missing heartbeats also detect a stopped host or checker. There
is no SMTP credential or dependency on the backend/Docker daemon in the host checker.

Plan for **three HTTP monitors plus three heartbeats**. Review the provider's current
[pricing](https://betterstack.com/pricing) before setup: its free tier is described as
**Free for personal projects**, so commercial PROD eligibility must be confirmed rather
than assuming that monitor count alone makes the service free. No paid features are
required or activated by this repository.

## 1. Prerequisites before future activation

- Provision the separate PROD environment, with its own credentials, databases and Redis.
- Configure DNS and valid HTTPS for `mtmls.online` (frontend) and `api.mtmls.online` (API).
  These are intended PROD addresses, not a claim that either service is deployed now.
- Create the monitoring account, verify the recipient email and enable email incident and
  recovery notifications for all checks. Keep recipient/on-call settings in Better Stack.
- Implement and test a PROD backup job that encrypts and stores database/configuration
  backups outside the PROD host. Verify remote integrity and perform an isolated restore.
  The DEV-to-Mac exporter and server-local deployment dumps are not this job.
- Choose actual host filesystems, memory thresholds, backup frequency and the marker path.
  The values below are initial defaults to review against the eventual PROD capacity/RPO.

Keep `MONITOR_ENABLED=0` until these prerequisites are complete. There is no production
backup implementation supplied by the monitoring scripts.

## 2. Configure external frontend and API checks

Create three independent monitors in Better Stack:

| Name | URL | Success | Initial interval | Timeout |
| --- | --- | --- | --- | --- |
| MTMS PROD frontend | `https://mtmls.online/` | HTTP 200 | 3 minutes | 10 seconds |
| MTMS PROD health | `https://api.mtmls.online/health` | HTTP 200 | 3 minutes | 10 seconds |
| MTMS PROD ready | `https://api.mtmls.online/ready` | HTTP 200 | 3 minutes | 10 seconds |

Keep TLS certificate verification enabled. Start with 60-second confirmation and recovery
periods where supported by the selected plan; choose faster checks later if the production
availability requirements demand them. Enable email for each monitor. Do not put passwords,
JWTs or other application credentials into these public checks.

The frontend check proves HTTP availability, not JavaScript correctness. After frontend
implementation, optionally add an application-specific response keyword and separately
consider browser journeys/error reporting. Do not configure an invented frontend keyword
before that frontend exists. For the API, optionally require `"status":"ok"` and
`"status":"ready"` respectively, accounting for the actual JSON formatting.

`/health` proves the HTTP process responds; `/ready` also checks PostgreSQL and Redis.
Neither verifies every business flow, migrations or external transport-information providers.
The checker below measures only its own host. If frontend and backend use separate VPSs,
provision distinct host configurations, state and heartbeat URLs on each relevant host.
For managed hosting/databases, use provider-specific resource metrics in addition to these
public API checks; one backend-host timer cannot observe those machines' RAM/disks.

## 3. Configure host and backup heartbeats

Under **Heartbeats → Create heartbeat**, create:

| Name | Expected period | Grace |
| --- | --- | --- |
| MTMS PROD disk: free below 15% / 1 GiB, or free inodes below 5% | 60 seconds | 240 seconds |
| MTMS PROD memory: MemAvailable below 10% for 3 checks | 60 seconds | 240 seconds |
| MTMS PROD backup: no verified offsite backup within 26 hours | 60 seconds | 240 seconds |

These are starting thresholds. Keep the period/grace consistent with the installed timer
and review the backup threshold against the actual production backup schedule. Enable
email and save the three secret URLs directly in the root-only config. URLs normally look
like `https://incidents.betterstack.com/api/v1/heartbeat/TOKEN`; the checker also supports
its documented legacy `uptime.betterstack.com` hostname. Do not paste URLs into chat, Git,
command arguments or screenshots.

The checker sends a normal heartbeat for health and appends `/fail` for an unhealthy
condition. Explicit failure also handles an unhealthy first run, rather than leaving an
uninitialized heartbeat waiting forever. Incidents/recoveries drive emails; a persistent
problem is not a new scheduled email every minute. Configure additional escalation or
reminder rules in the provider if needed.

## 4. Offsite backup confirmation contract

Configure `BACKUP_SUCCESS_MARKER` to the actual production job's completion file. The
example is `/var/lib/mtms-backup-prod/last-successful-offsite-backup`. It must be a regular
file, not a symlink, with exactly these two lines in this order:

```dotenv
APP_ENV=prod
BACKUP_STORAGE=offsite
```

Its modification time is the completion time in the PROD host's clock. The backup job
must atomically replace this file **only after** a complete, encrypted offsite copy has
been uploaded and its remote integrity verified. Keep the previous marker unchanged
on any dump, encryption, upload or verification failure. A local dump or an upload
attempt must never refresh it. A missing, malformed, future-dated or expired marker
reports failure. DEV markers and records of local-only backups cannot satisfy this check.

For example, integrate this pattern into the future backup job running as root. The two
command names are placeholders for that job, not existing runnable repository commands:

```bash
if run_reviewed_prod_backup && verify_remote_backup; then
  umask 077
  install -d -m 700 /var/lib/mtms-backup-prod
  backup_marker_tmp="$(mktemp /var/lib/mtms-backup-prod/.success.XXXXXX)"
  printf 'APP_ENV=prod\nBACKUP_STORAGE=offsite\n' > "$backup_marker_tmp"
  mv -f -- "$backup_marker_tmp" /var/lib/mtms-backup-prod/last-successful-offsite-backup
else
  exit 1
fi
```

Adapt both paths if choosing another location. Do not run only the marker-writing portion
to make an alert green. The marker is an attestation by the backup job, not independent
proof that the backup remains stored or can restore: schedule restore rehearsals and
check storage retention separately. The checker does not create this marker.

## 5. Future installation on the PROD host

The checker needs Linux `/proc/meminfo`, GNU coreutils, Bash, curl, flock and systemd.
Package commands below target Ubuntu/Debian; adapt them if PROD uses another distribution.
Do not reuse the existing DEV IP, SSH target or monitoring URLs.

On the Mac, replace these placeholders with the separately provisioned PROD SSH identity:

```bash
PROD_SSH_TARGET='deploy@PROD_SERVER_IP'
PROD_SSH_KEY="$HOME/.ssh/mtms_prod_ed25519"
scp -i "$PROD_SSH_KEY" -r ops/monitor "$PROD_SSH_TARGET:~/"
```

On that PROD host (files uploaded under `~/monitor`):

```bash
sudo apt update
sudo apt install -y curl util-linux
sudo install -d -m 700 /etc/mtms-monitor-prod
sudo install -m 700 -o root -g root "$HOME/monitor/mtms-monitor.sh" /usr/local/sbin/mtms-monitor-prod
if ! sudo test -f /etc/mtms-monitor-prod/monitor.env; then
  sudo install -m 600 -o root -g root "$HOME/monitor/monitor.env.example" /etc/mtms-monitor-prod/monitor.env
fi
sudo nano /etc/mtms-monitor-prod/monitor.env
```

Fill the URLs and actual production paths/thresholds, keeping `MONITOR_ENABLED=0` for now
and `APP_ENV=prod`. The script refuses enabled configurations for another environment
and refuses a missing/relative marker path or the known `/opt/mtms-dev/` marker location.
The dedicated config/state paths and unit names prevent sharing state with DEV.

Review `DISK_PATHS` for every local filesystem holding application data, Docker volumes,
logs and backup staging. The defaults `/`, `/var/lib/docker` and `/var/backups` do not
cover arbitrary mounts or managed storage. Missing metrics report failure. Keep the
trusted shell config root-owned, mode 600. It is separate from app configuration and the
Docker image; retain secrets in a password manager or recover them through the provider.

Install and validate the units, without starting or enabling them:

```bash
sudo install -m 644 -o root -g root "$HOME/monitor/mtms-monitor-prod.service" /etc/systemd/system/
sudo install -m 644 -o root -g root "$HOME/monitor/mtms-monitor-prod.timer" /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/mtms-monitor-prod.service /etc/systemd/system/mtms-monitor-prod.timer
sudo systemctl daemon-reload
```

Installing files or deploying a backend image does not activate this timer or create
provider resources. The sample configuration remains disabled by default.

## 6. Future activation and acceptance checks

Activate only after the production environment and backup job have been approved and
provisioned. Set `MONITOR_ENABLED=1` in `/etc/mtms-monitor-prod/monitor.env`, then:

```bash
sudo mtms-monitor-prod
sudo systemctl enable --now mtms-monitor-prod.timer
sudo systemctl list-timers mtms-monitor-prod.timer
```

With the sample disabled configuration, the command exits 0 after printing that monitoring
is disabled and sends nothing. Enabled checks return 0 when healthy and delivered, 1 for
unhealthy metrics or transport failure, and 2 for invalid configuration. Do not interpret
exit 0 alone as proof of activation; confirm enabled settings, metric output and dashboard.
A oneshot can show **inactive (dead)** after success or **failed** after a detected problem;
the timer continues scheduling. Read metrics without secret URLs using:

```bash
sudo journalctl -u mtms-monitor-prod.service -n 50 --no-pager
```

Verify all **six** checks leave **Pending**, correct email recipients receive incidents
and recovery messages, and secrets never appear in logs. Heartbeats start missed-beat
monitoring after their first request; verify the dashboard reflects the initial report.
Use a separate temporary test monitor pointing to an intentionally absent path to test
email delivery without stopping the actual frontend/API or changing live PROD monitors.
For missed-heartbeat testing, use a separate temporary test heartbeat and stop sending
only that test heartbeat; do not pause all production checks as an acceptance shortcut.

The timer runs about once a minute after a boot delay. Low memory uses `MemAvailable`,
which accounts for reclaimable cache, and fails on the third consecutive bad sample;
recovery resets its counter. Network/provider trouble may look like missed heartbeats,
so inspect the local journal. The checker never deletes files or restarts applications.
Use provider maintenance settings for planned production outages. Monitoring is only
operational after host installation, provider configuration and real email delivery have
been verified; none of those future actions are performed by this documentation update.

References: [monitor setup](https://betterstack.com/docs/uptime/monitoring-start/),
[heartbeats and explicit failures](https://betterstack.com/docs/uptime/cron-and-heartbeat-monitor/),
[heartbeat email configuration](https://betterstack.com/docs/uptime/api/create-a-hearbeat/).
