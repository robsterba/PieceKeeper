# PieceKeeper lookup sidecar

A tiny FastAPI service that answers PieceKeeper's barcode scans from an
**offline corpus** plus optional upstream APIs, caching every answer. It is
the "community catalog seed": every lookup result — imported or fetched —
lands in its SQLite corpus, so coverage grows with use and never repeats an
upstream call.

PieceKeeper talks to it through the built-in `http` lookup provider; the
sidecar never talks to PieceKeeper's database.

## How it resolves a barcode

1. **Corpus hit** → answer instantly (no external call).
2. **Recent miss** (inside the TTL) → 404 without asking upstream again —
   the free-tier quota is precious.
3. **Upstreams in order** (MySpeedPuzzling first when a PAT is configured,
   then UPCitemdb keyless; EAN-DB second when a JWT is configured) → the
   first hit is inserted into the corpus and returned.
4. **Upstreams answered but nobody knew** → the miss is recorded and 404
   returned. If every upstream failed (rate limit, network), nothing is
   recorded: the next scan asks again.

PieceKeeper treats every answer as an *unverified hint*: a scan that misses
defers to the worker, the worker asks this sidecar, the hit lands as an
unverified catalog entry, and the next scan resolves locally. Users confirm
or fix the details, and the community verification flow takes it from there.

## Run it

```bash
# .env: LOOKUP_PROVIDERS=["http"] and LOOKUP_HTTP_URL are commented out —
# enable both, then:
docker compose --profile lookup up -d
curl http://localhost:8010/health     # {"status":"ok","corpus":0}
```

Caution: the `8010` above is the port published **on the host**, for checks
like this curl. Inside the compose network the sidecar listens on `8000`,
which is what PieceKeeper's containers must use:
`LOOKUP_HTTP_URL=http://lookup:8000/api/barcode` — `:8010` (or `localhost`)
there makes every scan miss the sidecar.

`api` and `worker` read the provider config on their next start — if they
were already running, restart them after flipping the env.

## The one-time corpus import (UhttBarcodeReference)

The [UhttBarcodeReference](https://github.com/papyrussolution/UhttBarcodeReference)
dump is an open, freely downloadable reference of ~5.7M retail barcodes with
names, brands, and categories. Import it once, before your first scanning
session (PieceKeeper caches misses permanently, so a barcode scanned before
the import will not be re-asked):

```bash
# 1. Download the full dump (7z) from the repo's Releases page and extract
#    it (needs 7zip: apt install p7zip-full)
7z x uhtt_barcode_ref*.7z

# 2. Copy it into the running sidecar and import (puzzle rows only, the
#    default; ~5,000 of the 5.7M rows look like puzzles)
docker compose cp uhtt_barcode_ref*.txt lookup:/tmp/dump.tsv
docker compose exec lookup python -m app.importer /tmp/dump.tsv
```

Re-running the import is safe (upsert). `--all` keeps non-puzzle rows too if
you ever want a generic barcode cache, and `--source` tags the rows for the
`/api/stats` breakdown.

## MySpeedPuzzling upstream (opt-in)

[MySpeedPuzzling](https://myspeedpuzzling.com) — the speed-puzzling
community site — documents a REST API whose
`GET /api/v1/puzzles?ean={code}` answers with the puzzle's name,
manufacturer, **exact piece count**, box image, and every EAN it carries.
That is better puzzle data than the retail databases, so the upstream leads
the chain when configured (it also spares UPCitemdb's small free quota; its
answers land in the corpus like any other upstream's).

To enable it:

1. Create an account at myspeedpuzzling.com (free).
2. Read and accept their API fair-use policy, then generate a **personal
   access token** in your profile settings (it looks like
   `msp_pat_…`; the token is yours — usage is audited per token).
3. Set `LOOKUP_MSP_TOKEN` in `.env` and restart the sidecar.

Notes:

- Their published limit is **60 requests/minute per token** (`429` with a
  `Retry-After` header); the sidecar treats that as a retry-later upstream
  failure, so a rate-limited scan asks again next time and nothing is
  negatively cached. Interactive scans sit far below the cap, and every
  answer is cached in the corpus forever.
- Point `LOOKUP_MSP_BASE_URL` at `https://sandbox.myspeedpuzzling.com` to
  develop against their sandbox (test accounts are published on their
  for-developers page).
- The API returns box images as storage paths; the sidecar resolves the
  public host once from `/api/v1/brands`' absolute `logo_url` (same host)
  and caches it for the process. Set `LOOKUP_MSP_IMAGE_BASE` to pin the
  host explicitly and skip that call.
- An empty result is a genuine miss (the barcode is not in their catalog);
  auth trouble (`401`/`403`) raises so the chain retries instead of
  recording a miss.

## Configuration

| Env var | Default | Notes |
| --- | --- | --- |
| `LOOKUP_DB_PATH` | `/data/lookup.db` | SQLite file in the mounted volume |
| `LOOKUP_UPCITEMDB_KEY` | empty | UPCitemdb is keyless by default: the EXPLORER tier needs no signup (~100 lookups/day, rate limited per IP). A paid DEV/PRO key only upgrades the quota |
| `LOOKUP_EANDB_KEY` | empty | ean-db.com JWT (free account = 250 lookups). Set it and EAN-DB joins the chain behind UPCitemdb; empty = disabled |
| `LOOKUP_MSP_TOKEN` | empty | myspeedpuzzling.com personal access token (fair-use policy + profile settings). Set it and MySpeedPuzzling leads the chain; empty = disabled |
| `LOOKUP_MSP_BASE_URL` | `https://myspeedpuzzling.com` | API base; the sandbox is `https://sandbox.myspeedpuzzling.com` |
| `LOOKUP_MSP_IMAGE_BASE` | empty | Public host for card images (derived from `/api/v1/brands` when empty) |
| `LOOKUP_MISS_TTL_DAYS` | `30` | How long an upstream miss is remembered before re-asking |
| `LOOKUP_BOOTSTRAP_IMPORT` | empty | Import this TSV on boot when the corpus is empty (e2e uses the shipped sample) |
| `LOOKUP_PORT` (compose) | `8010` | Host port for the sidecar |

## API

- `GET /api/barcode/{barcode}` → the match (brand, title, piece_count,
  artist, dimensions, image_url, confidence, source) or 404
- `GET /health` → status + corpus size (compose healthcheck)
- `GET /api/stats` → corpus and miss counts, rows by source
- `GET /api/status` → upstream chain + corpus counts (the admin
  Integrations card's one-call ping)

## Development

```bash
cd lookup
uv sync
uv run pytest          # unit tests (SQLite in tmp, no containers)
uv run ruff check app tests && uv run mypy
```

The sample corpus at `fixtures/sample-corpus.tsv` doubles as the format
reference: `ID, UPCEAN, Name, CategoryID, CategoryName, BrandID, BrandName`,
tab-separated, UTF-8.

## Notes

- Piece counts come from title heuristics (multi-language unit keywords,
  bare numbers only for puzzle-like rows) — anything the regexes miss shows
  up as `0` and the user fixes it in PieceKeeper's confirm/fix flow.
- UhttBarcodeReference publishes no explicit license file; it is fine for
  private self-hosted use. Re-publishing the corpus as a public database
  would deserve a closer look first.
- GEPIR (GS1's free GTIN-owner lookup) is a possible future upstream; it
  only names the brand owner, so it is left out until that is worth having.
