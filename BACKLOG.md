# Backlog

Follow-ups deferred from shipped features, plus ideas that are agreed but
not yet scheduled. Each entry records the problem and the touch points so
picking one up starts with a decision, not a discovery pass. The design
sketches behind built features live in the git history (and are summarized
in [CHANGELOG.md](CHANGELOG.md)).

---

## The community catalog as a first-class surface, and admin management to match

**Status: building for v1.1.0** as designed below.

**Problem.** The `puzzle` table is already a global shared catalog — one
row per barcode (or pack member), with verification state, provenance, and
moderation flags — but it is only visible through private surfaces: your
own items, a scan match, Discover, and the admin triage queue. There is no
way to browse the community's catalog as itself. The admin area can edit
entries but cannot see the whole picture: no app-wide reporting (which
collections hold a puzzle, how many members completed it), the accounts
page only flips admin flags (no deactivate, password reset, or membership
view), and public share links have no owner-independent kill switch.

**Recommended design: browse the catalog as itself; admin reports
aggregate; accounts act, never edit identities.**

1. **Community catalog browse (every authenticated member).**
   `GET /api/v1/catalog/puzzles` already lists with search, verified
   filter, paging, and a total; add a `source` filter (user / provider /
   import provenance) and build the Catalog page on it — entry cards with
   the box image and verification state. A per-entry stats endpoint
   returns **counts only**: collections holding it, items, completions,
   distinct solvers. Unverified entries stay visible with a badge —
   members already see them on every scan match; hiding them now would
   change scan semantics. Superuser affordances (verify, edit) layer into
   the same page — one catalog experience with moderation overlaid,
   matching how item pages already let anyone correct an unverified entry.
2. **Admin overview (read-only aggregates).** One endpoint behind
   `current_superuser`: catalog size with verified/unverified split, open
   flags, accounts (total/active), workspaces, items, completions (total
   and last 30 days), active shares, and top-10 lists by completions and
   by ownership. Counts only — the dashboard answers "how is the instance
   doing", not "who is doing what".
3. **Accounts: review and act.** Search by email; per-account detail
   (memberships with workspace name and role, item and completion counts);
   deactivate/reactivate with the last-superuser guard; admin-set
   password reset; display-name fix. **Emails are never rewritten**: the
   email is the login identity — a wrong address means deactivate and
   re-register. Deactivation revokes the account's refresh tokens, so
   sessions die with the account, not at the next token expiry.
4. **Shares admin.** List every share link (owner email, workspace name,
   kind, created/revoked) and revoke any of it — a public read-only
   surface gets an owner-independent kill switch.

**Privacy line (fixed):** admin reporting shows counts, never member
identities or solve times; identity data (emails, memberships) stays
superuser-only; members' private data (times, notes, photos) is not
exposed anywhere new.

**Touch points when built:**

- Backend: catalog router (source filter, stats endpoint), admin
  router/service/schemas (overview, account detail/patch/reset, shares),
  refresh-token revocation on deactivate, openapi snapshot refresh.
- Frontend: Catalog page + nav entry, admin Overview panel, accounts
  upgrade (search, detail, actions), Shares panel.
- E2E: catalog-browse, admin-overview, admin-accounts, admin-shares specs.

**Open questions (settled during build):**

- Public catalog visibility: authenticated users only — matches the scan
  pipeline; closed instances stay closed. Anonymous browsing is what share
  links already cover, per workspace.
- Pack siblings on the catalog entry view: read from the same-barcode
  rows via the existing search (no new endpoint).
- Account deletion: out of scope for 1.x — a member's items and
  completions live in shared workspaces; deactivate + retention is the
  honest answer. Revisit only if a public instance ever needs
  right-to-erasure tooling.

---

## Deferred follow-ups

### Multi-puzzle packages (built in v0.23)

- **Scanner-sidecar pack parsing:** the lookup sidecar returns one entry
  per barcode; a known pack could answer with all members so the scan
  flow offers "add all N" directly.
- **URL-ingest "4 x 500" heuristics:** store pages that name the member
  counts ("4 x 500 pieces") could prefill the pack editor in the add form.
- **Pack-level verification:** members verify per catalog row today; a
  pack-level verification is a possible later refinement.
- **Pack labels in the table view:** collection cards show the member
  label; the table columns do not yet.

### The permanent completion record (built in v0.24)

- **Public shared views:** the sharing module could surface
  `completed_at` for gone puzzles the same way the covers grid does.
- **Logging a completion on a traded-away item:** blocked as
  not-completable today — rare, revisit if it bites.
