# Manual DEV backups to a Mac

No additional hosting service is required. Run `backup-to-mac.sh` on the Mac to export
the remote PostgreSQL database and deployment configuration, download them over SSH,
verify SHA-256 checksums and save an AES-256 encrypted disk image. The image contains
`database.dump`, `.env.dev`, `compose.dev.yaml`, `Caddyfile`, `compose.https.yaml`, a UTC
start timestamp and checksums. Both HTTPS files are required even if the exporter was
previously installed before HTTPS: update the installed exporter and the Mac script
together. A missing/empty HTTPS file aborts the export rather than producing a partial backup.
Redis is a disposable cache. The scripts use macOS's built-in `hdiutil`, SSH, tar and
checksum utilities; PostgreSQL tools run in the existing PostgreSQL 18 container.

Backups are manual: run daily while DEV is in use and before migrations or deployments.
Do not change configuration or migrate during an export. Recovery can lose everything
since the last successful copy. An offline/sleeping Mac does not make new backups.

## 1. Install the exporter once

On the Mac, from the repository root:

```bash
scp -i ~/.ssh/mtms_dev_ed25519 ops/backup/mtms-dev-export.sh \
  andrei@2.29.195.177:/opt/mtms-dev/
ssh -i ~/.ssh/mtms_dev_ed25519 -t andrei@2.29.195.177 \
  'sudo install -o root -g root -m 700 /opt/mtms-dev/mtms-dev-export.sh /usr/local/sbin/mtms-dev-export'
```

Enter the server user's sudo password if requested. No application restart or image
publication is required. The root-owned exporter reads only `/opt/mtms-dev` and creates
a unique, temporary export for the sudo caller. It validates the database archive listing
before making it available for download. It does not change the database or run migrations.

If a Storage Box timer from an earlier setup was installed, disable it before switching:
`sudo systemctl disable --now mtms-dev-backup.timer`. This is unnecessary if that setup
was never installed. Storage Box is not required by these scripts.

## 2. Create a backup from the Mac

```bash
bash ops/backup/backup-to-mac.sh
```

If the private key cannot be read, the script prints its path and exits before connecting.
Select the actual private key with `MTMS_SSH_KEY` as shown below; never use the `.pub` file.

The script defaults to `andrei@2.29.195.177` and `~/.ssh/mtms_dev_ed25519`. It may ask for
the SSH key passphrase and the server user's sudo password. SSH multiplexing reuses the
authenticated connection for the download; the API tunnel does not need to be running.
`hdiutil` asks for an encryption password and may ask again when verifying the image.
Use a strong password saved in a password manager outside this VPS. Do not put it in shell
arguments, source code or chat. Forgetting it prevents recovery.

Success prints the full path under `~/MTMS-Backups/`, with a timestamp and UUID in the
filename. A complete image is moved there only after checksum and disk-image checks pass.
These are DEV backups. The Mac script does not update any production monitoring marker.
Future PROD monitoring requires a separate verified offsite backup job as described in
[`MONITORING.md`](MONITORING.md); neither DEV Mac copies nor local deployment dumps count
as a successful production offsite backup.
There is no automatic expiry of older copies. Keep enough free disk space for the download,
extracted dump and encrypted image, and delete old copies manually only after testing a
newer one. Never store backups inside the Git repository.

To use another target/key/destination:

```bash
MTMS_SSH_TARGET=andrei@SERVER_IP \
MTMS_SSH_KEY="$HOME/.ssh/mtms_dev_ed25519" \
MTMS_BACKUP_DIR="$HOME/MTMS-Backups" \
bash ops/backup/backup-to-mac.sh
```

Temporary plaintext is restricted to the current user on the Mac and the sudo caller on
the VPS, then removed on completion or normal failure. A forced kill, power loss or network
failure may leave `/var/tmp/mtms-dev-export-UUID` on the server or `mtms-mac-backup.*` under
the Mac's temporary directory. The script reports remote cleanup failures; remove only the
identified export after checking the run has finished. Deleting files is not secure erasure
on SSDs; use FileVault to protect the Mac's local disk. An encrypted image on a Mac still
shares that computer's loss risk, so keep another copy on an external disk when practical.

## 3. Verify recovery

Open the `.dmg` in Finder, enter its password, and check that all seven files are present.
`.env.dev` is hidden in Finder; Command-Shift-period toggles hidden files. With the image
mounted as `/Volumes/MTMS-DEV-Backup`, run on the Mac:

```bash
cd /Volumes/MTMS-DEV-Backup
shasum -a 256 -c SHA256SUMS
```

Then restore the dump to an isolated, disposable PostgreSQL 18 container on the Mac with
Docker Desktop running. The production/DEV databases are not used:

```bash
docker run -d --name mtms-restore-check --network none \
  -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=mtms_restore_test postgres:18
docker exec mtms-restore-check pg_isready -U postgres -d mtms_restore_test
```

Repeat the readiness check until it reports accepting connections. The temporary container
has no network and no published ports; trust authentication is only for this rehearsal.

```bash
docker exec -i mtms-restore-check pg_restore --exit-on-error \
  --no-owner --no-privileges -U postgres -d mtms_restore_test \
  < /Volumes/MTMS-DEV-Backup/database.dump
docker exec mtms-restore-check psql -U postgres -d mtms_restore_test \
  -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM users; SELECT count(*) FROM shipments;'
```

Verify expected records and record the snapshot filename, outcome and recovery time.
Remove only the disposable container and its anonymous volume when finished:

```bash
docker rm -fv mtms-restore-check
hdiutil detach /Volumes/MTMS-DEV-Backup
```

A readable archive or valid checksum alone is not a restoration test. Full disaster
recovery also needs a newly configured VPS, restored `.env.dev`/Compose/Caddyfile with protected
permissions, PostgreSQL credentials/owner recreated, the dump restored before starting
the recorded application image, renewed GHCR read access, and API/auth/tenant checks.
Other databases and cluster-wide roles are outside this dump; Compose recreates the
current `mtms_dev` owner. Keep the tested image digest accessible in GHCR.
Caddy's certificate volumes are not copied; keep the existing volumes during ordinary
updates. On a replacement VPS, Caddy can obtain new certificates using restored DNS/domain
settings and reachable ports 80/443. Restore `DEV_API_DOMAIN` and the proxy network/IP
settings together with both Compose files.

References: [PostgreSQL archives](https://www.postgresql.org/docs/18/app-pgdump.html),
[pg_restore](https://www.postgresql.org/docs/18/app-pgrestore.html),
[encrypted Mac disk images](https://support.apple.com/guide/disk-utility/dskutl11888/mac).
