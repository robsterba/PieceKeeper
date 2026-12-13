#!/bin/sh
# PieceKeeper backup: database (pg_dump custom format), media volume, and
# the lookup sidecar's corpus — three timestamped files in /backups (the
# host ./backups bind). Runs from the sidecar's cron (entrypoint.sh) or by
# hand: docker compose --profile backup run --rm backup /usr/local/bin/backup.sh
# Restore: see backup/README.md — a backup is only real once restored.
set -u

POSTGRES_USER="${POSTGRES_USER:-piecekeeper}"
POSTGRES_DB="${POSTGRES_DB:-piecekeeper}"
BACKUP_DIR="${BACKUP_DIR:-/backups}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"

STAMP="$(date +%Y%m%d-%H%M%S)"
umask 022
mkdir -p "$BACKUP_DIR"
FAILED=0

step() { echo "[$(date '+%Y-%m-%dT%H:%M:%S')] $*"; }

# Database: custom format (compressed, restorable with pg_restore; selective
# restore possible). Auth comes from PGPASSWORD (manual runs) or the .pgpass
# the entrypoint writes (cron runs — busybox crond passes no container env).
step "database -> piecekeeper-db-$STAMP.dump"
if pg_dump -h db -U "$POSTGRES_USER" -Fc \
  -f "$BACKUP_DIR/piecekeeper-db-$STAMP.dump" "$POSTGRES_DB"; then
  :
else
  echo "  database dump FAILED"
  rm -f "$BACKUP_DIR/piecekeeper-db-$STAMP.dump"
  FAILED=1
fi

# Media: completion photos and box images. A file written mid-archive makes
# tar exit non-zero — the archive is still restorable and the next run
# catches the straggler, so it warns instead of failing the whole backup.
step "media -> piecekeeper-media-$STAMP.tar.gz"
if tar -czf "$BACKUP_DIR/piecekeeper-media-$STAMP.tar.gz" -C /srv/media . \
  2>"$BACKUP_DIR/.media-tar-$STAMP.err"; then
  rm -f "$BACKUP_DIR/.media-tar-$STAMP.err"
else
  echo "  media archive note: $(tail -1 "$BACKUP_DIR/.media-tar-$STAMP.err" 2>/dev/null || echo 'tar error')"
  rm -f "$BACKUP_DIR/.media-tar-$STAMP.err"
fi

# Lookup corpus: a SQLite file live in its container (WAL mode: the trio
# db/-wal/-shm is archived together so sqlite can recover on restore).
# Writes are rare (upstream answers only); the Uhtt import can always
# rebuild the corpus if a torn copy ever lands badly (lookup/README.md).
step "lookup corpus -> piecekeeper-lookup-$STAMP.tar.gz"
if tar -czf "$BACKUP_DIR/piecekeeper-lookup-$STAMP.tar.gz" -C /srv/lookup . \
  2>"$BACKUP_DIR/.lookup-tar-$STAMP.err"; then
  rm -f "$BACKUP_DIR/.lookup-tar-$STAMP.err"
else
  echo "  lookup archive note: $(tail -1 "$BACKUP_DIR/.lookup-tar-$STAMP.err" 2>/dev/null || echo 'tar error')"
  rm -f "$BACKUP_DIR/.lookup-tar-$STAMP.err"
fi

# Retention: sweep backup pieces older than BACKUP_KEEP_DAYS. The log file
# is not a piece, so it survives.
step "retention: keeping $BACKUP_KEEP_DAYS days"
find "$BACKUP_DIR" -maxdepth 1 -type f -name 'piecekeeper-*' -mtime "+$BACKUP_KEEP_DAYS" -delete

if [ "$FAILED" -eq 0 ]; then
  step "done"
else
  step "done (WITH FAILURES — see above)"
fi
exit "$FAILED"
