# Backlog

Design sketches for features we have agreed to build, but that are not yet
scheduled. Each entry records the problem, a recommended approach, the
touch points, and the open questions — so picking one up starts with a
decision, not a discovery pass.

---

## Multi-puzzle packages (one box, several puzzles)

**Status: built in v0.23** as designed below — pack members as sibling
catalog rows, the pack add endpoint, the add-form pack editor, the
pack-aware duplicate guard, item-page chips and sibling links, and CSV
round-trip. Deferred follow-ups: scanner-sidecar pack parsing, URL-ingest
"4 x 500" heuristics, pack-level verification (members verify per row
today), and pack labels in the table view.

**Problem.** A single retail box often contains several distinct puzzles —
a 4-pack of 500s, or a mixed set (one 1000 + two 500s). The members share
box-level facts (UPC/barcode, image, brand, box title, finished sizes) but
each is solved, timed, and shelved on its own. Today the model cannot
represent this: the catalog dedupes one row per barcode
(`uq_puzzle_barcode`, migration 0002), so adding all members collapses
them onto a single Puzzle row — one shared piece count, one title, one
image. Stats and pieces/min go wrong the moment the members' piece counts
differ, and there is no way to say which of the four you have solved.

**Recommended design: pack members as sibling catalog rows.**

Keep "one catalog row = one solvable puzzle" and make the package a thin
grouping overlay on the Puzzle table:

- New nullable columns on `puzzle`: `pack_index` (1-based position) and
  `pack_size`. `NULL` pack_index = a normal single-puzzle box (the default
  and the overwhelming majority of rows).
- The unique barcode index relaxes to two partial indexes:
  one row per barcode where `pack_index IS NULL` (singles stay deduped),
  and unique `(barcode, pack_index)` where `pack_index IS NOT NULL`.
- Box-level facts stay denormalized on every member row (same barcode,
  same image_url, same brand, same box title), so no joins are needed for
  list/detail rendering and nothing about the catalog's shape changes for
  existing queries.
- Each member gets its own piece count, and an optional short label
  ("Cow", "Lighthouse") shown as a chip; `title` remains the box title so
  brand+title search and duplicate matching still group the set.
- A `CollectionItem` continues to reference exactly one member row. This
  is the core win: **everything downstream already treats an item as one
  puzzle** — completions, timers, stats, loans, reshelve, traded-away,
  member colors, recommendations, the duplicate guard — and keeps working
  untouched. Adding a pack creates N items, one per member, all unopened
  on the same shelf; from there each lives its own lifecycle.

**Why not a separate `package` table.** Moving the barcode to a pack entity
renormalizes the catalog: scanner pipeline, MSP import, verification
(which row is verified — pack or member?), community contribution
provenance, and every barcode-keyed dedupe rule would all need the extra
hop. The overlay design touches one migration and a handful of flows.

**Touch points when built:**

- Migration: relax `uq_puzzle_barcode` into the two partial indexes above.
- Catalog dedupe: an incoming barcode that matches pack members must not
  collapse onto "first entry wins" — it joins the pack instead.
- Add form: a "this box contains multiple puzzles" control revealing a
  piece-count list (one row per member, optional label); one save creates
  the members and one item each. Scan flow: a scanned barcode that is a
  known pack offers "add all N" or pick members.
- Item page: "Part 2 of 4" chip, sibling links; collection cards show the
  member label + its own piece count.
- Duplicate guard (v0.22): matching a pack you partially own should say
  "you own 2 of 4 from this box" with "add the rest", not "add anyway".
- CSV import/export: pack columns; export should round-trip.
- E2E: add a pack via the form, solve one member, verify stats and the
  duplicate-guard pack-aware notice.

**Open questions (settle before building):**

- Member labeling: optional free-text label vs auto "Puzzle N of N" —
  recommend both (auto label until overridden).
- Should the pack support its own title distinct from the box title
  (e.g. licensed sets where each member is named on the box back)?
  Recommend keeping one title + per-member labels for now.
- Verification (Phase 4 flows): verify per member row; a pack-level
  verification is a possible later refinement.
- Store/URL lookup prefill: "4 x 500 pieces" heuristics in url-ingest —
  nice-to-have, not required for the first cut.

---

## The permanent completion record (traded away ≠ never solved)

**Status: built for v0.24** as designed below — the completed_at column,
the never-clear rule on every path to completed (logged, manual, add
form, CSV import, MSP import), the covers-grid checks keyed off the
record with a gone-marker on traded tiles, the shelf-default list with
the "Show traded away" toggle, the item-page "Completed <date>" chip,
and CSV round-trip of the column.

**Problem.** Status is one field carrying two facts: progress (unopened
→ in progress → completed) and possession (on shelf / lent out / traded
away / wishlist). Trading away overwrites the progress fact: the
covers-grid checks keyed on `status === 'completed'` vanish, the badge
that said Completed now says Traded away, and a solved-and-given-away
puzzle reads as if it had never been solved. The completion rows were
never deleted — only the presentation lost the thread.

**Recommended design: pin the progress fact in its own column.**

- `collection_item.completed_at` (Date, nullable): the earliest known
  date the item was finished. Set on every path that reaches completed
  (logged completion with its date, manual flip, add-as-completed,
  CSV import, MSP import) and never cleared by any later move. A
  backdated completion moves the date earlier; nothing moves it later.
- Full model split (separate `shelf_state` from `status`) was rejected:
  every filter, badge, constraint, CSV column, and e2e spec keys on the
  single status today; one column delivers the record without the blast
  radius.
- Backfill: items with completion rows take their earliest solve date;
  completed-status items without rows take their last-touch date; the
  traded-away-and-manually-completed rows are unrecoverable (nothing
  recorded the fact — flagged as a known gap at migration time).

**What it looks like on screen:**

- Covers tiles key the per-member colored checks off completed_at, so
  they survive a trade-away; traded tiles dim and carry a corner
  gone-marker (an out-of-the-box arrow).
- The default collection list reads as the shelf — traded-away items
  leave it — with a persisted "Show traded away" toggle in the filters
  sheet and an empty-state shortcut when the shelf is bare.
- The item page shows a "Completed <Mon YYYY>" chip beside the Traded
  away badge; the completions section already kept the full history.
- CSV export/import round-trips the column.

**Deferred follow-ups:**

- Shared public view (sharing module) could surface completed_at for
  gone puzzles the same way.
- Letting a completion be logged directly on a traded-away item (today
  blocked as not-completable) — rare, revisit if it bites.
