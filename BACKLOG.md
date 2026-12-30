# Backlog

Follow-ups deferred from shipped features, plus ideas that are agreed but
not yet scheduled. Each entry records the problem and the touch points so
picking one up starts with a decision, not a discovery pass. The design
sketches behind built features live in the git history (and are summarized
in [CHANGELOG.md](CHANGELOG.md)).

---

## Deferred follow-ups

### The community catalog as a first-class surface, and admin management (built in v1.1.0)

- **Catalog-entry editing on the catalog pages:** the detail page grew the
  one-tap superuser verify, but trusted edits still happen only in the
  moderation panel; an inline edit on the entry page would finish the
  "one catalog experience" idea.
- **Accounts list paging:** the admin accounts panel lists every account
  with its actions; on instances with hundreds of members the admin page
  grows enormous — page or virtualize when one gets that big.
- **Account deletion tooling:** out of scope for 1.x — a member's items
  and completions live in shared workspaces, so deactivate + retention is
  the honest answer. Revisit only if a public instance ever needs
  right-to-erasure tooling.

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
