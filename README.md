# PieceKeeper

Self-hosted, Docker-containerized web app for jigsaw puzzle collectors: track
the collection, log completions (timed or not), time solves with a
server-authoritative clock, dig into speed and competition stats, and share a
community puzzle catalog.

**Current release: v1.2.0** — the admin area is a tabbed, desktop-first
workspace (overview, catalog, accounts, shares, integrations, feedback —
one view at a time, deep-linkable), and the accounts list pages through a
large membership. The member-facing API contract is frozen: breaking
changes to it require a major version bump (the superuser-only admin
endpoints are tooling for the bundled frontend and may evolve in minor
releases). The release history lives in
[CHANGELOG.md](CHANGELOG.md).

- Changelog: [CHANGELOG.md](./CHANGELOG.md)
- Original build plan: [docs/build-plan.md](./docs/build-plan.md)
- Theme spec: [style.md](./style.md) (source of truth for all UI)

## Features

**Collection**
- Statuses (unopened, in progress, completed, lent out, traded away,
  wishlist), tags, storage locations, missing pieces, notes; logging a
  completion flips the item to completed by itself
- Personal 1-5 enjoyment ratings: your own star rating per puzzle, kept
  private per member like solve times (rated on the item page or when
  logging a completion; feeds the stats average and the Discover ranking)
- Autocomplete on free-text fields: previously used tags, shelf names, and
  lender names surface as datalist suggestions (tags also match
  case-insensitively, so "Flowers" reuses "flowers" instead of forking)
- Search, filter, and sort; card grid, minimized covers grid, and table
  views
- Loans: who borrowed what, and for how long; "Mark returned" is one tap
  on the collection page — the status lands where reality puts it
  (completed if it was ever finished, unopened otherwise) and the reshelve
  prompt asks where it goes back
- Wishlist to owned in one tap: "I bought this" on the item page (with the
  reshelve prompt) or on a Discover card flips it to unopened in place
- Trading a puzzle away clears its storage location — a shelf on a puzzle
  you no longer have is stale data waiting to confuse someone
- Box images and detail images; CSV import and export live in Settings
- Box photo in the add screen: when a scan (or URL lookup) finds nothing,
  pick or paste an image while adding — it uploads with the new catalog
  entry, no second trip through edit; if the upload fails after saving,
  the item page offers a retry from the catalog entry section
- Duplicate guard on add: before saving, the form checks your shelves for
  the same brand and title (case-insensitive) or barcode, any status —
  "Open" jumps to the copy you already have, "Add anyway" covers the
  deliberate second copy (competitions want twins)
- Multi-puzzle packages: a single box holding several puzzles — toggle
  "this box contains multiple puzzles", give each member its piece count
  and an optional name, and the box lands as one card per puzzle; members
  share the barcode and box image but live their own lifecycles (status,
  solves, shelf), the item page links the rest of the box, and the
  duplicate guard recognizes a pack barcode and offers the pack flow
  (a second box is still "Add anyway"; CSV export/import round-trips the
  pack columns)
- Add by URL: paste a store product link and the add form prefills as an
  unverified hint (JSON-LD → OpenGraph → heuristics, SSRF-guarded fetch);
  a store-published EAN composes with the barcode pipeline like a scan,
  and bot-walled marketplaces degrade gracefully to manual entry

**Community catalog and scanning**
- Scan a barcode (phone camera) to add a puzzle; lookup resolves
  catalog → community → async providers
- Catalog browse (/catalog): the community's shared entries as one page,
  filterable by provenance, with per-entry app-wide stats — collections
  holding it, items, completions, distinct solvers (counts only, never
  who) — and a one-tap verify for superusers
- Lookup sidecar (opt-in, compose profile `lookup`): an offline barcode
  corpus (UhttBarcodeReference import) plus optional UPCitemdb/EAN-DB
  upstreams, a MySpeedPuzzling catalog upstream (documented API, exact
  piece counts), and a `serper` provider that searches the web for unknown
  barcodes and parses the product pages it finds,
  cached so every answer — imported or fetched — keeps serving; scans
  enrich into unverified community entries automatically
- Scan-to-verify: puzzlers converge on one verified catalog entry;
  unverified entries can be corrected by anyone, verified ones by flagging
- Admin area (/admin): an instance overview (catalog, accounts, activity
  aggregates and top-10 lists — counts only, never who), moderation (flag
  queue, duplicate merges, catalog editing with an unverified-first triage
  queue, paging, in-place verify, and per-entry collection usage), feedback
  review, account management (email search, membership and activity
  drill-down, deactivate/reactivate with sessions revoked at once,
  admin-set password resets, display-name fixes), and a shares card that
  lists every public link with an owner-independent revoke
- Admin integrations card: a live view of the lookup pipeline — provider
  configuration, sidecar reachability and corpus size, worker heartbeat and
  queue backlog, cached enrichment activity — plus a per-provider live
  check (the serper check spends one search credit, everything else is free)
- MySpeedPuzzling import (settings page): link a personal access token and
  bring your solve history in as completions — timed results tagged speed
  (or competition/casual, your choice), untimed relax solves as casual,
  puzzles matched into the community catalog, re-imports are no-ops

**Completions and timing**
- Log past completions with or without a time
- Server-authoritative timer: pause/resume, multi-session solves, survives
  reloads and app switches (event stream holds the truth, not the tab);
  Wake Lock keeps the screen on during a solve
- The shelf keeps up with the solve: starting a timer flips the item to
  in progress (lent-out loans untouched), and logging a completion asks
  "where does it live now?" — one chip tap reuses a known shelf instead of
  a trip through edit, "All there / Missing some" chips record whether
  every piece made it back in the same breath, and the prompt retires per
  device from its checkbox or Settings
- Tag a timed session as a speed run or a competition at stop time
- Completion photos: EXIF/GPS stripped at ingest, web/thumb derivatives
  generated by the worker

**Stats and speed puzzling**
- Aggregate stats: completions, active time, pieces assembled, pieces/min by
  piece-count bucket; untimed solves count as completed but never skew the rate
- Speed dashboard: personal records per puzzle size, pieces/min scatter,
  recent solve history
- Competition stats on their own or aggregated with speed runs — casual
  solves never appear in either view
- Public read-only share links for the collection or the stats page

**Households**
- Share one collection: create a household in Settings and invite the people
  you puzzle with — a single-use link works for brand-new accounts (register
  with the token) and existing ones (accept in place)
- Everyone logs their own completions against the shared shelf; times, stats,
  speed data, and photos stay private to each member by default
- The always-visible "Completed by You (Dec 1) · Sam (Dec 28)" indicator shows
  who has finished what — dates only, never times
- Member check colors: each member picks a color in Settings (a small fixed
  palette), and the covers grid shows one colored check per person who
  finished a puzzle — blue and purple side by side answer "who has done this
  one?" at a glance; the completed-by line and the household card carry the
  same color dots, and unset members keep the default green
- Done together? A completion logged with a group size of 2+ marks every
  current household member as completed
- Opt-in sharing: flip "Shares my stats" and your times and stats unlock for
  the household (member chips on the stats and speed pages, labeled
  completion rows); public stats links always expose only the link creator's
  numbers
- First name on the profile so members read as people, not email prefixes

**Extras**
- Feedback: a header box sends bugs, ideas, and questions straight to the
  instance owner's review queue
- Quick Add: one hub for add-by-URL and scan/UPC entry, with the panels
  chosen in Settings
- Discover: ranked what-to-build-next from the wishlist and the shelf, led
  by the box image, with an optional LLM-written narrative (any
  OpenAI-compatible endpoint)
- PWA: installable, offline add queue synced on reconnect, light/dark/AMOLED
  themes

## Quick start (dev stack)

```bash
cp .env.example .env        # edit secrets
docker compose up --build   # app on http://localhost:8000 (API_PORT)
```

Every release is also published as a prebuilt image
(`ghcr.io/robsterba/piecekeeper:v<version>`, built and pushed by CI), if you
would rather pull than build.

Registration is open by default: anyone can create an account, and an invite
token is only needed to join a family/shared catalog. The first account
created on a fresh database becomes the superuser (the instance owner). Set
`REGISTRATION_MODE=invite` for a closed instance where every sign-up
requires a token.

Interactive API docs live at `/api/docs`; the SPA is served by the api
container with history-mode fallback, so the PWA works without CORS setup.

## Architecture

Stack: Python 3.12+ / FastAPI, PostgreSQL (only), SQLAlchemy 2.0 + Alembic,
procrastinate job queue, React 18 + Vite PWA (TypeScript).

One Docker image, two roles:
- `api` — runs Alembic migrations, then serves the SPA and the API
- `worker` — photo derivatives, async barcode provider lookups, and
  recommendation narratives, all through the Postgres-backed job queue

Data is workspace-scoped: every user gets a personal workspace, and members
of a shared (household) workspace see its items. Completions, photos, and
timers are per-user and private — a household shares the shelf, never the
solve times, unless a member opts in to sharing.

Media storage is swappable: a local volume by default, or any S3-compatible
backend (`STORAGE_BACKEND=s3`/`minio`, e.g. SeaweedFS, Garage, R2).

## Backups

A compose sidecar (profile `backup`) dumps the database, the media volume,
and the lookup corpus into `./backups` nightly and ages files out after
`BACKUP_KEEP_DAYS`. Enable it with `COMPOSE_PROFILES=lookup,backup` (or
`--profile backup`), run one immediately with `make backup`, and copy the
directory off the host regularly. Restore procedures — tested, not aspirational —
are in [backup/README.md](backup/README.md).

## Configuration

All knobs live in `.env` (see `.env.example` for the full annotated list):

| Setting | Default | Notes |
| --- | --- | --- |
| `REGISTRATION_MODE` | `open` | `invite` = closed instance (every sign-up needs a token); otherwise tokens only join a family catalog |
| `API_PORT` | `8000` | Host port for the api container |
| `ACCESS_TOKEN_TTL_SECONDS` | `3600` | Access-token lifetime; the client refreshes transparently at expiry |
| `REFRESH_ROTATION_GRACE_SECONDS` | `30` | A just-rotated refresh token stays re-rotatable for this long (tabs race one token); replays past the window trip reuse detection, logout is never graced |
| `STORAGE_BACKEND` | `local` | `local` volume or `s3`/`minio` |
| `LOOKUP_PROVIDERS` | `[]` | Barcode lookup adapters in priority order; `["http"]` enables the lookup sidecar, `"serper"` the search fallback |
| `LOOKUP_HTTP_URL` | empty | The sidecar's barcode endpoint (required for the `http` provider) |
| `LOOKUP_UPCITEMDB_KEY` | empty | Sidecar only: UPCitemdb runs keyless on the free tier; a key only upgrades the quota |
| `LOOKUP_EANDB_KEY` | empty | Sidecar only: ean-db.com JWT; empty disables that upstream |
| `LOOKUP_MSP_TOKEN` | empty | Sidecar only: myspeedpuzzling.com personal access token; empty disables that upstream |
| `LOOKUP_SERPER_KEY` | empty | serper.dev API key (required for the `serper` provider) |
| `MSP_BASE_URL` | `https://myspeedpuzzling.com` | MySpeedPuzzling import: their API base (sandbox for testing) |
| `MSP_FIXTURE_ENABLED` | `false` | Serves a mock MySpeedPuzzling API for e2e/CI; never enable in production |
| `LOOKUP_PORT` | `8010` | Sidecar only: host port |
| `URL_LOOKUP_ALLOW_PRIVATE_TARGETS` | `false` | e2e/CI only: lets add-by-URL fetches reach private/container addresses |
| `RECOMMENDATION_LLM_URL` | empty | OpenAI-compatible chat endpoint; empty disables narratives |

## Repository layout

```
backend/      FastAPI app (core/ + modules/), Alembic migrations, tests
frontend/     React 18 + Vite TypeScript PWA shell
lookup/       Barcode lookup sidecar (opt-in compose profile; its own README)
backup/       Scheduled backup sidecar scripts + restore docs (its own README)
e2e/          Playwright end-to-end tests (desktop + 375px mobile)
docs/         The original build plan (design history)
CHANGELOG.md  Release notes, v0.2.0 to the present
VERSION       Single source of truth for the app version (semver, no v prefix)
```

## Development

Prerequisites: Docker (backend tests use testcontainers Postgres), `uv`, and
Node 22. Common tasks are Make targets:

```
make backend-test        # pytest + coverage gate (>=85%), real Postgres
make backend-lint        # ruff check + format check (same gates as CI)
make backend-typecheck   # mypy
make frontend-install    # npm install
make frontend-test       # vitest
make frontend-dev        # Vite dev server (HMR), proxies /api to :8000
make openapi             # regenerate backend/openapi.json contract snapshot
make e2e                 # compose stack up, full Playwright suite
make cloud-parity        # same image under compose.cloud.yaml (external DB,
                         # S3-compatible storage, open registration)
```

API contract flow (breaking changes must be intentional):
1. Change backend schemas/routers.
2. `make openapi` regenerates `backend/openapi.json`; a snapshot test fails
   on drift, so commit the regenerated file.
3. `cd frontend && npm run generate:api` regenerates
   `frontend/src/api/schema.d.ts` from the snapshot.

Releases flow through `make release VERSION=x.y.z`: it bumps the `VERSION`
file (which feeds `/api/version`, the UI badge, and the OpenAPI snapshot's
`info.version`) and refreshes the contract snapshot in the same commit —
never edit `VERSION` directly. Add a `CHANGELOG.md` entry, commit, tag
`vx.y.z`, and push; CI then publishes the image to ghcr.io tagged
`v<version>`.

## CI

Every push and PR (`.github/workflows/ci.yml`) runs:
- **Backend** — ruff, mypy, pytest with coverage gate (real Postgres via
  testcontainers)
- **Frontend** — eslint, tsc, vitest
- **E2E** — the compose stack plus the Playwright suite on desktop and
  375px mobile viewports, then a cloud-parity boot of the same image against
  an external-style DB and S3-compatible storage
- **Image** — on main, CI also builds and publishes the image to ghcr.io,
  tagged `latest` and `v<version>`
