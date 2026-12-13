# PieceKeeper backups

A small compose sidecar (profile `backup`) that puts three timestamped files
into `./backups` on the host every night, and keeps the last
`BACKUP_KEEP_DAYS` of them:

| File | Contents |
| --- | --- |
| `piecekeeper-db-<stamp>.dump` | Full database via `pg_dump` custom format (compressed, `pg_restore`-able) |
| `piecekeeper-media-<stamp>.tar.gz` | The media volume: completion photos, box images |
| `piecekeeper-lookup-<stamp>.tar.gz` | The lookup sidecar's corpus (imported rows **plus every upstream answer you paid quota for**) |

Everything else — code, config, the corpus's Uhtt source — is re-creatable.
These three files are the irreplaceable part.

## Enable

Add `backup` to your enabled profiles, then up:

```bash
# .env
COMPOSE_PROFILES=lookup,backup
# or one-off: docker compose --profile backup up -d
docker compose up -d
```

The schedule is cron syntax in the **container's** timezone (UTC unless you
set `TZ` in the service environment); default `0 3 * * *`, retention 14 days:

```bash
# .env
BACKUP_SCHEDULE=0 3 * * *
BACKUP_KEEP_DAYS=14
```

Run one immediately (also a good post-deploy smoke test):

```bash
make backup
# or: docker compose --profile backup run --rm backup /usr/local/bin/backup.sh
```

Progress lands in `./backups/backup.log`; each run appends three lines
(database / media / lookup) plus a retention line.

## Offsite

The sidecar only writes local files — a backup on the same disk as the data
is not a backup. Copy `./backups` somewhere else regularly, e.g. from another
machine or a scheduled job on the host:

```bash
rsync -a --remove-source-sentinel user@server:docker/piecekeeper/backups/ /mnt/backup/piecekeeper/
```

Keep the host `backups/` directory private (`chmod 700 backups`): the dump
contains user emails and password hashes.

## Restore

Pick the newest files and work through the three sections. Order matters
only for `api`/`worker` downtime — restore the database first so uploaded
photos re-referenced by the DB are never served half-restored.

### Database

Against the running stack (drops and recreates the app's objects, keeps
everything else in the cluster):

```bash
cd ~/docker/piecekeeper   # wherever compose runs
docker compose exec -T db pg_restore -U piecekeeper -d piecekeeper \
  --clean --if-exists < backups/piecekeeper-db-<stamp>.dump
```

### Media

Stop the writers, replace the volume's contents, start again:

```bash
docker compose stop api worker
docker run --rm -v piecekeeper_media-data:/target \
  -v "$(pwd)/backups:/backups" alpine \
  sh -c 'rm -rf /target/* && tar -xzf /backups/piecekeeper-media-<stamp>.tar.gz -C /target'
docker compose start api worker
```

### Lookup corpus

Same pattern with the lookup volume; restart the sidecar so it reopens the
database file:

```bash
docker run --rm -v piecekeeper_lookup-data:/target \
  -v "$(pwd)/backups:/backups" alpine \
  sh -c 'rm -rf /target/* && tar -xzf /backups/piecekeeper-lookup-<stamp>.tar.gz -C /target'
docker compose --profile lookup restart lookup
```

The corpus is the least critical piece: worst case, re-run the Uhtt import
(lookup/README.md) and lose only the upstream answers that had not yet been
asked into the catalog.

## Caveats

- **Postgres version match**: the sidecar uses `postgres:16-alpine` so
  `pg_dump` matches the `db` service major. If you ever bump the db image's
  major version, bump the backup image with it.
- **Password characters**: cron auth goes through `/root/.pgpass`, which
  cannot hold passwords with colons or backslashes (quote-free format).
  Plain alphanumerics — the common case — are fine; anything exotic needs
  manual `PGPASSWORD`-based runs (`docker compose exec db pg_dump ...`).
- **Media mid-write**: a photo uploaded while the archive runs makes tar
  exit non-zero; the archive is still restorable and the next nightly run
  includes the straggler. The log marks it as a note, not a failure.
- **Restore before you need one**: after enabling, run `make backup`, then
  walk the three restore sections once against a scratch target. A backup
  that has never been restored is a hope, not a backup.
