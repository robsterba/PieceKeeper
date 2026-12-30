# Changelog

Notable, user-facing changes per release. The `VERSION` file and the git
tags are the source of truth; CI publishes each main-branch build to
`ghcr.io` tagged `v<version>`.

## 1.2.0 — the admin area on tabs, and a paged accounts list

Admin is desktop-first tooling, so the six stacked cards became a tab bar
and the accounts list pages. One superuser-only endpoint changed response
shape (noted below); the member-facing API is untouched.

- Admin tabs: Overview, Catalog, Accounts, Shares, Integrations, Feedback.
  The active tab rides in the URL (?tab=accounts) so refresh, back, and
  bookmarks land where the admin left off; arrow and Home/End keys move
  between tabs; on phone widths the bar scrolls sideways instead of
  wrapping. Only the active tab's panel mounts — the page that grew past
  30,000 px on a real database now renders one working view at a time
- Accounts pagination: GET /api/v1/admin/users now returns one page plus
  the total under the current filter ({items, total}, with limit and
  offset, default 50) — the same envelope as the catalog lists. Admin API
  consumers must read the new shape. The accounts panel pages 50 at a time
  with Prev/Next, hides the pager while everything fits one page, and
  restarts at page one on every new search
- The catalog detail page's "Edit in admin" link targets the Catalog tab,
  where the editing actually lives
- The admin endpoints are now explicitly scoped as tooling for the
  bundled frontend: they may evolve in minor releases, while the
  member-facing API keeps the 1.0 freeze

## 1.1.0 — the community catalog, and an admin suite to match

The puzzle table was always a global shared catalog; now it is visible as
itself, and the instance owner can finally see and run the whole instance.
The privacy line throughout: admin reporting shows counts, never which
member did what; identity data stays superuser-only.

- Community catalog browse: a new Catalog page (nav between Collection
  and Discover) lists the shared entries with box images and verification
  state, filterable by provenance (user, provider, import); the entry
  detail page shows app-wide usage stats — collections holding it, items,
  completions, distinct solvers — and superusers get a one-tap verify in
  place
- Admin overview: instance-wide aggregates in one card — catalog size
  with verified split, open moderation flags, accounts with active split,
  workspaces, items, completions with a 30-day window, live share links,
  plus top-10 lists of the most completed and most owned entries
- Account management: email search, a per-account drill-down (workspace
  memberships with roles, item and completion counts),
  deactivate/reactivate (deactivation kills every live session at once),
  admin-set password resets, and display-name fixes. Emails are never
  rewritten — the address is the login identity; a wrong one means
  deactivate and re-register. The guards keep the instance sane: the last
  superuser cannot be demoted or deactivated, and nobody deactivates
  themselves
- Shares admin: every public share link in one list — whose workspace it
  exposes, its kind, its owner — with an owner-independent revoke, so a
  public surface is always the instance owner's call
- E2E grew three admin specs (overview, accounts, shares) and one catalog
  spec; 152 tests pass on desktop and 375px mobile against a fresh stack

## 1.0.0 — first stable release

The 1.0 line: the feature set is complete, the flows are covered by the
e2e suite, and the API contract is frozen. Breaking changes to the API
now require a major version bump.

- Top-level render guard: a crash in any page swaps the content area for
  a reload card (header and navigation stay alive) instead of a white
  screen in an installed PWA
- Release cleanup: retired the unused `/api/v1/collection/tags` endpoint
  (superseded by the suggestions endpoint since v0.17), removed dead code
  and an unused dev dependency, and fixed the Alembic metadata so
  `--autogenerate` no longer sees most tables as droppable
- Docs reorganized for the release: the original build plan moved to
  `docs/build-plan.md`, this changelog was added, and the README now
  reflects the 1.0 state
- E2E suite restructured: shared auth scaffolding extracted into
  `e2e/tests/helpers.ts` (removing ~800 duplicated lines) and the
  version-named specs renamed after the features they protect
- Doc fixes: invalid rsync flag in the backup restore guide, and the
  UPCitemdb key documented correctly (keyless by default; a key only
  upgrades the quota)
- `REFRESH_ROTATION_GRACE_SECONDS` added to `.env.example` (it was
  documented in the README but missing from the annotated list)

## 0.24.0 — 2026-12-27

- The permanent completion record: trading a puzzle away no longer erases
  the fact it was solved — per-member colored checks survive on the covers
  grid, the item page keeps a "Completed <date>" chip, and CSV round-trips
  the fact
- The shelf reads as the shelf: traded-away items leave the default list,
  with a persisted "Show traded away" toggle
- Resilient URL imports: bot-walled stores degrade gracefully to manual
  entry instead of failing the add; camera-detected barcodes carry into
  the prefill; stored catalog image URLs upgrade to HTTPS on deployments
  behind TLS

## 0.23.0 — 2026-12-27

- Multi-puzzle packages: one box holding several puzzles becomes one card
  per member, each with its own piece count and lifecycle; members share
  the barcode and box image, the duplicate guard recognizes packs, and CSV
  round-trips the pack columns

## 0.22.0 — 2026-12-26

- One-tap lifecycle moves: "Mark returned" on loans, wishlist-to-owned in
  one tap, and trading away clears the stale shelf
- Truth at the moment: the duplicate guard on add warns before a second
  copy lands, and the reshelve prompt records whether every piece made it
  back

## 0.21.0 — 2026-12-26

- The shelf keeps up with the solve: starting a timer flips the item to
  in progress, and logging a completion asks where it lives now — one chip
  tap reuses a known shelf
- Per-page count on the collection page

## 0.20.0 — 2026-12-25

- Per-member colored completed checks on the covers grid: each household
  member picks a color in Settings and "who has done this one?" reads at
  a glance

## 0.19.0 — 2026-12-18

- Consolidated collection filter bar (search, filters, and the view
  toggle in one compact row) and icons in the header nav

## 0.18.0 — 2026-12-15

- Box photo in the add screen: pick an image while adding; it uploads with
  the new catalog entry. Compact collection page and settings

## 0.17.0 — 2026-12-15

- Logging a completion flips the item to completed by itself; add/edit
  forms autocomplete previously used tags, shelf names, and lenders

## 0.16.0 — 2026-12-14

- Personal 1-5 enjoyment ratings replace the retired difficulty field:
  private per member, feeds the stats average and the Discover ranking

## 0.15.1 — 2026-12-14

- Seamless session refresh across redeploys: transparent access-token
  refresh with a rotation grace window for racing tabs

## 0.15.0 — 2026-12-13

- MySpeedPuzzling results import: link a personal access token and bring
  your solve history in as completions, matched into the community catalog

## 0.14.0 — 2026-12-13

- MySpeedPuzzling as a lookup upstream: exact piece counts lead the
  barcode-scan chain

## 0.13.0 — 2026-12-13

- Scheduled backups: a compose sidecar dumps the database, media, and
  lookup corpus nightly with retention; tested restore procedures

## 0.12.2 — 2026-12-13

- Sidecar diagnostics name the pinged URL

## 0.12.1 — 2026-12-13

- SPA shell and service worker revalidate on every load — updates land on
  the next visit, not the next cache expiry

## 0.12.0 — 2026-12-13

- Admin integrations card: a live view of the lookup pipeline with a
  per-provider check

## 0.11.2 — 2026-12-12

- serper search provider: unknown barcodes get a web search; found
  product pages are parsed with the add-by-URL pipeline

## 0.11.1 — 2026-12-12

- EAN-DB as a second lookup upstream

## 0.11.0 — 2026-12-12

- Admin catalog management at scale: paging, unverified-first triage,
  in-place verify, and per-entry usage; Discover cards lead with box art

## 0.10.2 — 2026-12-12

- External box images mirror into local storage (no hotlinking at
  render time)

## 0.10.1 — 2026-12-11

- Keyless UPCitemdb free tier by default; upstream misses retry instead
  of poisoning the cache

## 0.10.0 — 2026-12-11

- Barcode lookup sidecar: an offline corpus plus cached upstreams behind
  one provider, opt-in via the compose `lookup` profile

## 0.9.2 — 2026-12-11

- Quick Add hub, piece-count filters, a feedback box, an admin area with
  accounts, and open registration by default (invite tokens only join a
  family)

## 0.9.1 — 2026-12-10

- Summer garden palette; solid green completed checks on covers

## 0.9.0 — 2026-12-10

- UI refresh: collection-first navigation, covers grid view, Discover,
  CSV tools in Settings

## 0.8.0 — 2026-12-08

- Household catalogs: share one collection; completions, times, and
  photos stay private per member

## 0.7.0 — 2026-12-08

- Add a puzzle by store URL: paste a product link, get a prefilled,
  SSRF-guarded add form

## 0.6.0 — 2026-12-07

- Untimed completions, competition stats split from speed runs, and
  competition tagging at stop time

## 0.5.0 — 2026-12-06

- Collection in depth: detail images, loans with one-tap returns, and the
  table view

## 0.4.1 — 2026-12-06

- Brand logo and favicon

## 0.4.0 — 2026-12-06

- Box image uploads from the item page; CSV import with a row-level
  report

## 0.3.0 — 2026-12-06

- Collection views with box images

## 0.2.0 — 2026-12-06

- The phased build: core collection with statuses and stats (Phase 1),
  PWA with barcode scanning and photos (Phase 2), server-authoritative
  timers and the speed dashboard (Phase 3), community catalog
  verification, moderation, and share links (Phase 4), and the
  recommendations module with S3-compatible storage and the cloud-parity
  compose (Phase 5)
