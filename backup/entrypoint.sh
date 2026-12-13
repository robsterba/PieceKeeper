#!/bin/sh
# Backup sidecar entrypoint. busybox crond runs jobs with a minimal
# environment — the container env is NOT passed to cron jobs — so auth is
# staged via /root/.pgpass (root-only) and the non-secret knobs are inlined
# into the schedule line. With arguments, runs that command instead, which
# is how `make backup` / `docker compose run` trigger one-off runs (those
# keep the full compose env anyway).
set -eu

POSTGRES_USER="${POSTGRES_USER:-piecekeeper}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-}"
POSTGRES_DB="${POSTGRES_DB:-piecekeeper}"
BACKUP_SCHEDULE="${BACKUP_SCHEDULE:-0 3 * * *}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"

# .pgpass: db:port:*:user:password (a password with colons/backslashes
# needs escaping — documented in backup/README.md).
echo "db:5432:*:${POSTGRES_USER}:${POSTGRES_PASSWORD}" > /root/.pgpass
chmod 600 /root/.pgpass

mkdir -p "$BACKUP_DIR"
CRON_LINE="${BACKUP_SCHEDULE} BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS} POSTGRES_USER=${POSTGRES_USER} POSTGRES_DB=${POSTGRES_DB} /usr/local/bin/backup.sh >> ${BACKUP_DIR}/backup.log 2>&1"
echo "$CRON_LINE" | crontab -

if [ "$#" -gt 0 ]; then
  exec "$@"
fi

echo "[entrypoint] backups scheduled: '${BACKUP_SCHEDULE}' (container timezone, default UTC), log: ${BACKUP_DIR}/backup.log"
exec crond -f
