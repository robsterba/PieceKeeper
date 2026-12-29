# PieceKeeper: Jigsaw Puzzle Collection App

A phased build plan for a self-hosted, Docker-containerized web app for avid jigsaw puzzlers to track their collection, log completions, time their solves, and share a community puzzle catalog. Designed to scale to an optional cloud-hosted version.

---

## 1. Goals & Persona

**Primary persona:** an avid jigsaw puzzler with a growing collection (dozens to hundreds of boxes) who wants to know at a glance: what they own, what they've finished, how long it took, and what to build next. Often works at a table with a phone nearby, not a laptop.

**Core jobs to be done**

- Add a puzzle to my collection in under 30 seconds, ideally by scanning the barcode
- See what I own, what's unopened, and what's in progress
- Log a completion: date, time taken, who helped, and a photo of the finished puzzle
- Time a speed-solve accurately (pause/resume, multi-session)
- Compare my times across piece counts (pieces/min, not just raw time)

**Value-adding extras for this persona (included in the model from day one)**

- Status tracking: unopened / in progress / completed / lent out / traded away
- Missing-piece count and condition notes
- Physical storage location (shelf, bin number)
- Wishlist (puzzles I want, scannable in a store)
- Tags, brand, artist, piece count, finished dimensions, difficulty rating
- Personal stats dashboard: total pieces assembled, avg pieces/min, completion streaks

---

## 2. Key Decisions & Rationale

| Decision | Choice | Why |
|---|---|---|
| Backend | **Python 3.12+ / FastAPI** | You know it best; async, auto OpenAPI docs, huge test ecosystem. Familiarity beats marginal framework gains. |
| Frontend | **React 18 + Vite PWA, TypeScript** | Most mature PWA + camera/barcode library support (html5-qrcode, ZXing, BarcodeDetector API). TypeScript shared types via generated OpenAPI client. |
| Database | **PostgreSQL only** | Same DB for self-host and cloud; docker-compose makes it free to run locally. Do NOT dual-support SQLite: it doubles the test matrix and hides concurrency bugs. |
| ORM / migrations | SQLAlchemy 2.0 + Alembic | Standard, battle-tested, migration files reviewable in PRs. |
| Architecture | **Modular monolith** | Microservices are overkill and will slow you down. Enforce module boundaries internally so any module can be extracted later. |
| Auth | fastapi-users (or similar) with JWT + refresh tokens | Multi-user from Phase 0. Self-host: admin invites. Cloud: open registration. Don't build custom crypto. |
| Multi-tenancy | **Workspace-scoped data** (see §5) | One model that works for solo self-hosters, families, and a multi-tenant cloud. |
| Media | S3-compatible object storage abstraction | Local volume/MinIO for self-host, real S3 in cloud. Same app code, config only. |
| Mobile | **PWA first** | Installable, camera access, offline-tolerant. Native apps (Expo/React Native reusing the same API) deferred until PWA validates demand. |
| Theming | **Rob's standard theme spec** (light + dark, CSS variables, WCAG AA) | Apply to all UI from the first component onward. |

**Where I'd push back on the original brief**

1. **Barcode scanning is an identifier capture, not a guaranteed lookup.** Puzzle UPCs have poor coverage in commercial product databases: puzzles are niche, regionally released, and constantly reissued. Design the flow as: scan → try local/community catalog → try optional lookup providers → pre-filled manual entry form. The barcode is always saved even if lookup fails, so the community catalog grows with every scan. Never block adding a puzzle on a failed lookup.
2. **Don't start with native apps.** The PWA covers 90% of the phone use cases (camera scanning works in-browser on Android and iOS). Revisit native only if PWA limitations bite (background timers, widgets, lock-screen notifications).
3. **Don't build microservices "for scale."** The modular monolith with an internal event bus gives you the extensibility you asked for (AI recommendations, integrations) without the operational tax. Cloud scaling of this app is a solved problem: stateless API containers + Postgres + object storage.

---

## 3. Architecture

```mermaid
flowchart TD
  subgraph Client
    PWA["PWA (React + Vite)"]
    SW["Service Worker: offline cache + sync queue"]
  end
  subgraph Containers
    API["FastAPI API (stateless)"]
    WRK["Background worker: images, lookups, stats"]
    DB[("PostgreSQL")]
    S3[("Object storage: local volume or MinIO or S3")]
  end
  EXT["Lookup providers (optional, pluggable)"]
  PWA --> SW
  SW --> API
  API --> DB
  API --> S3
  WRK --> DB
  WRK --> S3
  WRK --> EXT
  API -. "in-process event bus" .- WRK
```

**Container layout (docker-compose)**

- `api`: FastAPI app, uvicorn workers, healthcheck at `/health`
- `worker`: same image, different entrypoint (arq or Dramatiq; lightweight, not Celery)
- `db`: postgres:16 with named volume
- `proxy` (optional): the app behind your existing Nginx Proxy Manager on boxy, or Traefik if standalone

One image, two roles (api/worker) keeps CI simple and cloud parity exact. All config via environment variables (12-factor): `DATABASE_URL`, `STORAGE_BACKEND=local|minio|s3`, `STORAGE_*`, `JWT_SECRET`, `LOOKUP_PROVIDERS`, `REGISTRATION_MODE=invite|open`.

**Module layout (modular monolith)**

```
app/
  core/            # config, db, auth, events, storage abstraction
  modules/
    catalog/       # global puzzle catalog + barcode lookups (read-heavy, shared)
    collection/     # workspace-owned puzzles, status, storage location
    completions/    # completion sessions, timing, photos
    stats/         # aggregations, dashboards, exports
    workspace/      # users, memberships, invites
    (future) recommendations/, sharing/, integrations/
```

Each module owns its models, schemas, service layer, and router. Modules talk to each other through service interfaces and the in-process event bus (e.g., `completion.logged` → stats module, future recommendations module), never by importing another module's tables directly. This is the "modular framework" hook: a new feature is a new module subscribing to existing events.

---

## 4. Data Model

```mermaid
erDiagram
  USER ||--o{ MEMBERSHIP : has
  WORKSPACE ||--o{ MEMBERSHIP : has
  WORKSPACE ||--o{ COLLECTION_ITEM : owns
  PUZZLE ||--o{ COLLECTION_ITEM : catalogued_as
  COLLECTION_ITEM ||--o{ COMPLETION : completed
  COMPLETION ||--o{ PHOTO : has
  COLLECTION_ITEM ||--o{ TAG_LINK : tagged
  TAG ||--o{ TAG_LINK : applies
  USER {
    uuid id
    string email
    bool is_superuser
  }
  WORKSPACE {
    uuid id
    string name
  }
  PUZZLE {
    uuid id
    string barcode
    string brand
    string title
    int piece_count
    string artist
    string dimensions
    string image_url
    string source
    bool verified
  }
  COLLECTION_ITEM {
    uuid id
    uuid workspace_id
    uuid puzzle_id
    string status
    string storage_location
    int missing_pieces
    int difficulty_rating
    string borrower
    date lent_out_at
    text notes
  }
  COMPLETION {
    uuid id
    uuid item_id
    uuid user_id
    timestamptz started_at
    timestamptz finished_at
    int active_seconds
    string mode
    text notes
  }
  PHOTO {
    uuid id
    uuid completion_id
    string object_key
    int width
    int height
  }
```

Key modeling points

- **Puzzle (global catalog) vs CollectionItem (workspace-owned)**: the catalog is shared across all users and eventually the community contribution target; your copy holds personal state. One catalog entry, many owners.
- **Completion carries both wall-clock span and `active_seconds`**: puzzlers finish over multiple evenings. `active_seconds` (sum of timed sessions, pause-aware) is the honest metric; span is context.
- **`mode` on completions**: `casual` vs `speed` vs `competition`, so speed-puzzling data stays comparable.
- **Lent-out tracking lives on CollectionItem**: `borrower` + `lent_out_at` set when status is `lent_out`. Added now because retrofitting a lending history later means a schema change plus backfill; as simple nullable fields it's free.
- Store barcode on the catalog row; a `barcode_lookups` cache table records provider results to avoid repeat API calls.

---

## 5. Multi-User & Multi-Tenancy

- Every user belongs to at least one **workspace** (default: personal, auto-created).
- All collection data is scoped by `workspace_id`; memberships carry roles (`owner`, `member`).
- **Self-hosted**: typically one workspace; first registered user is superuser and invites others; `REGISTRATION_MODE=invite`.
- **Cloud-hosted**: same binary; registration creates a new workspace per signup (tenant). Multi-tenant = row-level scoping by workspace, enforced in the service layer (and optionally Postgres RLS later). No separate DB per tenant: that's operational pain for zero benefit at this scale.
- Sharing a collection with a partner/family is the same mechanism as tenancy, so the household use case comes free.

---

## 6. Barcode Scanning Pipeline

1. PWA opens camera via `getUserMedia`; decode with native `BarcodeDetector` where available, ZXing-js fallback elsewhere.
2. POST barcode to `/catalog/lookup?barcode=...`
3. Server checks, in order: local catalog → community-contributed entries → pluggable lookup providers (each a small adapter class behind `LOOKUP_PROVIDERS` config; e.g., a paid UPC API can be added later by dropping in an adapter + API key, no code changes elsewhere).
4. Response: best match + confidence, or `not_found`.
5. `not_found` → pre-filled manual entry form (barcode already attached). On save, the puzzle is added to the catalog with `source=user`, `verified=false`.
6. Community verification: if another user later scans the same barcode, they see the unverified entry and can confirm or correct it (Phase 4 moderation flow).

Lookup calls run in the worker with caching; the API stays fast and providers can be disabled entirely with zero impact.

---

## 7. Speed Puzzling & Timing

- **Timer**: start / pause / resume / stop in the PWA; server-authoritative timestamps on start/stop events (client sends event stream, server computes `active_seconds`). Handles screen lock and app switching without corrupting the time.
- **Multi-session**: a completion can span many sittings; timer sessions accumulate.
- **Normalization**: pieces/min computed from `active_seconds` and piece count; dashboards compare across sizes. (Competitive speed puzzling uses raw time on a fixed piece count; support both views.)
- **Speed mode**: completions with `mode=speed` get a dedicated results view: time, pieces/min, date, solo/pair/team, optional photo.
- Phone-first: big touch targets for start/pause/stop; timer works with screen kept awake (Wake Lock API where supported).

---

## 8. Media Handling

- Upload from phone camera or file picker; multiple photos per completion (finished shot, WIP, box).
- Worker generates thumbnails + web-sized versions; originals kept in object storage.
- Strip EXIF/GPS on ingest (privacy), keep orientation.
- Storage abstraction (`core/storage.py`): `local` (volume + static serve), `minio`, `s3`. Thumbnails served via cache headers; signed URLs when S3.

---

## 9. Testing Strategy (extensive, from Phase 0)

**Backend (pytest)**

- Unit tests for service layer and pure logic (timer math, pieces/min, dedupe rules)
- Integration tests against real Postgres via testcontainers (never SQLite substitutes)
- API tests via httpx AsyncClient: auth, scoping (user A cannot see workspace B, ever), validation, pagination
- Migration tests: Alembic up/down on a seeded DB in CI
- Contract: OpenAPI schema snapshot diffed in PRs so breaking changes are visible
- Coverage target: ≥85% backend, 100% on auth + workspace scoping code

**Frontend (Vitest + React Testing Library)**

- Component tests for forms, timer, scanner states
- Playwright E2E: register → add puzzle manually → scan (simulated) → log completion → verify stats; run in mobile viewport (375px) as a first-class job
- Visual/theme smoke test asserting both light and dark themes render (per the theme spec)

**CI/CD (GitHub Actions)**

- Lint (ruff, mypy, eslint, tsc) → backend tests → frontend tests → E2E against `docker compose up` → build/push image to GHCR (main only)
- Every phase's PR must include tests for new behavior; acceptance criteria below are the definition of done

---

## 10. Deployment (homelab fit)

- Runs on any Docker CE host; dev on RXPS (its Docker is reserved for compose projects, so this fits), production instance can live on boxy/moxy as an Ansible-managed stack.
- Follow your existing pattern: hand-authored `compose.yaml` + `.env` in the repo (secrets in `.env`, never committed), runtime data on a named volume, stack deployed via the `files/<host>/<app>/` copy mechanism.
- Add to `host_vars` app_stacks list; healthcheck monitored by uptime-kuma; data volume covered by the existing iDrive backup set.
- Image pulled from GHCR (or built locally); `docker-update-checker` picks it up like the rest of the fleet.
- Remote access via Tailscale if wanted; no public exposure needed.

---

## 11. Cloud-Hosting Path (design now, execute later)

Because the app is stateless-API + Postgres + object storage + worker, scaling is configuration:

- Same GHCR image; managed Postgres (RDS/Cloud SQL); S3 backend; secrets via env
- Horizontal API scaling: no local state, no sticky sessions (JWT is stateless)
- Worker scales independently (image pipeline, lookups)
- Add reverse proxy + rate limiting, backups (nightly pg_dump to S3), and a `REGISTRATION_MODE=open` config
- Zero schema or code divergence between self-host and cloud is the design constraint to protect. Feature flags only where a hosted feature (billing, quotas) genuinely doesn't apply to self-host.

---

## 12. Phased Roadmap

Each phase is written to be paste-able to Vibe as a build brief. Don't start a phase until the previous one's acceptance criteria pass.

### Phase 0: Foundation
**Build**: repo scaffold (backend + frontend), docker-compose dev stack, CI pipeline, Alembic baseline, auth (register/login/refresh, invite mode), workspace scaffolding, health endpoint, theme spec applied to the app shell (light/dark toggle, CSS variables).
**Acceptance**: `docker compose up` gives a running app with login; CI green on push; auth tests pass; both themes render.
**Tests focus**: auth, scoping, CI wiring.

### Phase 1: Core Collection
**Build**: manual puzzle add/edit (brand, title, pieces, artist, dimensions, tags, image URL), collection list/grid with search, filters (status, brand, piece count, tags), status tracking including lent-out with borrower name and date, storage location, wishlist, completion logging (date, duration, notes, solo/group), basic stats page (completions, total time, avg by size), CSV/JSON export.
**Acceptance**: add a puzzle in under 30s manually; log a past completion; stats reflect it; mobile viewport E2E passes.
**Tests focus**: CRUD, filtering, stats math, export.

### Phase 2: PWA + Barcode + Photos
**Build**: manifest + service worker (installable, offline read of collection, queued adds synced on reconnect), camera barcode scanning with lookup pipeline (§6), photo upload with thumbnail worker, photo gallery per completion, EXIF stripping.
**Acceptance**: install on a phone; scan a real barcode and get either a match or a fast manual path; take and view photos; add a puzzle with no signal and see it sync later.
**Tests focus**: lookup pipeline (with fake providers), storage abstraction, sync queue, E2E scan simulation.

### Phase 3: Speed Puzzling
**Build**: timer (start/pause/resume/stop, multi-session, server-authoritative), speed mode completions, pieces/min dashboards, personal records, comparison charts (pieces/min vs piece count), Wake Lock, timer widget on home screen.
**Acceptance**: time a real solve across 2+ sittings; pause survives app switch; dashboard shows pieces/min correctly.
**Tests focus**: timer math (pause/resume edge cases, clock skew), session accumulation, dashboard aggregation.

### Phase 4: Community Catalog & Sharing
**Build**: user-contributed catalog entries, scan-to-confirm verification flow, dedupe/merge tooling (basic), public read-only share links for a collection or stats page, moderation flags.
**Acceptance**: two users scanning the same barcode converge on one verified catalog entry; share link works logged-out.
**Tests focus**: contribution rights, verification state machine, share-link authorization.

### Phase 5: AI, Integrations & Cloud (optional, pick as needed)
**Build**: recommendations module (subscribes to completion events; suggests next puzzle from wishlist/unopened based on brand, artist, difficulty, and solve history; responses include the `sponsored` and `source` flags per §14; local LLM via Ollama on RXPS or hosted API), optional Expo/React Native app reusing the API, cloud deployment hardening (§11).
**Acceptance**: recommendation endpoint returns sensible suggestions from seeded history; cloud compose file boots the same image.
**Tests focus**: recommendation heuristics with deterministic seeds, cloud config parity.

---

## 13. Risks & Watch-List

- **Barcode lookup coverage** will disappoint initially; the community catalog is the long-term fix. Set expectations in UI copy ("not found" is normal).
- **iOS PWA quirks**: camera works but background timers and push are limited; document known limits, revisit native in Phase 5 only if needed.
- **Photo storage growth**: cap per-photo size at upload (client-side resize to ~2048px), so self-host volumes stay small.
- **Scope creep via modules**: every new feature must be a module behind an event; if it can't be expressed that way, redesign it.
- **Clock skew**: never trust client timestamps for timing; server computes all durations.

---

## 14. Resolved Decisions & Monetization Hooks

**Resolved (Dec 2026)**

1. **Name**: PieceKeeper (confirmed; drop "working title" from branding)
2. **Paid UPC API**: deferred until there's a real userbase to justify it. The pluggable provider interface (§6) stays exactly as designed so an adapter + API key drops in with no code changes elsewhere.
3. **Borrower tracking**: included from Phase 1. `borrower` + `lent_out_at` on CollectionItem, set when status is `lent_out`.
4. **Catalog attribution**: brand, title, and piece count are sufficient attribution for community entries. No per-contributor license text in v1.

**Future monetization (backlog, but design the hooks now)**

Potential directions: sponsored puzzle recommendations, and paid/licensed access to the community catalog API. Two things are cheap now and painful later, so they're in the design from day one:

- **Recommendation responses carry a `sponsored` flag (default `false`) and a `source` field.** Sponsored slots then become a config/ranking change, not an API contract break for existing clients.
- **Catalog read endpoints are versioned (`/api/v1/catalog`) and structured so an API-key auth path can be layered on** without touching JWT auth for app users. Keep contributor provenance (`source`, contributing workspace) on catalog rows so future licensing terms can be applied per entry if ever needed.

Everything else monetization-related (billing, quotas, tiers) stays out of scope until there's user demand.

---

*Theme note: all UI must follow Rob's standard theme spec (light + dark, CSS variables only, WCAG AA verified pairings).*