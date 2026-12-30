import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../api/client";
import {
  PUZZLE_SOURCES,
  searchPuzzles,
  type PuzzleOut,
  type PuzzleSearchOut,
  type PuzzleSource,
} from "../api/catalog";
import { PuzzleImage } from "../components/PuzzleImage";

const PAGE_SIZE = 24;

/** Verified filter chips (v1.1): all entries, only confirmed ones, or the
 * queue another puzzler could confirm from a scan. */
type VerifiedFilter = "all" | "verified" | "unverified";

/** One pack member's chip text: its label when the box names the puzzle,
 * otherwise its position — "Part 2 of 4". */
export function packChipLabel(puzzle: PuzzleOut): string | null {
  if (puzzle.pack_label) return puzzle.pack_label;
  if (puzzle.pack_index != null) {
    return `Part ${puzzle.pack_index} of ${puzzle.pack_size ?? "?"}`;
  }
  return null;
}

/** v1.1 community catalog browse (Phase A): the shared catalog as a
 * member-facing page. Search, verified chips, and a provenance filter over
 * the same endpoint the admin triage view pages, with image-forward entry
 * cards leading to the per-entry detail page. */
export function CatalogPage() {
  const [query, setQuery] = useState("");
  const [verifiedFilter, setVerifiedFilter] = useState<VerifiedFilter>("all");
  const [source, setSource] = useState<"" | PuzzleSource>("");
  const [page, setPage] = useState(0);
  const [entries, setEntries] = useState<PuzzleSearchOut | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Any filter change returns to the first page.
  useEffect(() => {
    setPage(0);
  }, [query, verifiedFilter, source]);

  // Debounced search (the ModerationPanel cadence): typing settles before
  // the request fires; a slow earlier page can never overwrite a newer one.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchPuzzles(query, {
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        verified:
          verifiedFilter === "all" ? undefined : verifiedFilter === "verified",
        source: source || undefined,
      })
        .then((results) => {
          if (!cancelled) setEntries(results);
        })
        .catch((err) => {
          if (!cancelled) {
            setError(err instanceof ApiError ? err.detail : "Could not load the catalog");
            setEntries({ items: [], total: 0 });
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, verifiedFilter, source, page]);

  const firstShown = page * PAGE_SIZE + 1;
  const lastShown = page * PAGE_SIZE + (entries?.items.length ?? 0);
  const filtered = query.trim() !== "" || verifiedFilter !== "all" || source !== "";

  return (
    <div className="page">
      <div className="page-head">
        <h1>Catalog</h1>
      </div>
      <p className="form-hint">
        Every puzzle the community has scanned or added — shared by everyone
        who owns it.
      </p>

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      <div className="filter-bar">
        <input
          type="search"
          placeholder="Search brand, title, or artist…"
          aria-label="Search catalog"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="chip-row" role="group" aria-label="Verified filter">
          <button
            type="button"
            className="chip chip-toggle"
            aria-pressed={verifiedFilter === "all"}
            onClick={() => setVerifiedFilter("all")}
          >
            All
          </button>
          <button
            type="button"
            className="chip chip-toggle"
            aria-pressed={verifiedFilter === "verified"}
            data-testid="filter-verified"
            onClick={() => setVerifiedFilter("verified")}
          >
            Verified
          </button>
          <button
            type="button"
            className="chip chip-toggle"
            aria-pressed={verifiedFilter === "unverified"}
            data-testid="filter-unverified"
            onClick={() => setVerifiedFilter("unverified")}
          >
            Unverified
          </button>
        </div>
        <label>
          Source
          <select
            value={source}
            onChange={(e) => setSource(e.target.value as "" | PuzzleSource)}
          >
            <option value="">All sources</option>
            {PUZZLE_SOURCES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="form-hint">
        {entries === null
          ? "Loading…"
          : `${entries.total.toLocaleString()} ${verifiedFilter === "unverified" ? "unverified " : ""}entries`}
      </p>

      {entries === null ? (
        <p className="empty-state">Loading…</p>
      ) : entries.items.length === 0 ? (
        <div className="empty-state">
          <p>
            {filtered
              ? "Nothing in the catalog matches — try another brand, title, or artist."
              : "The community catalog is empty. Scan a puzzle and its entry lands here for every future puzzler."}
          </p>
          {!filtered ? (
            <Link to="/quick-add" className="btn">
              Scan a puzzle
            </Link>
          ) : null}
        </div>
      ) : (
        <ul className="recommendation-list">
          {entries.items.map((puzzle) => (
            <li key={puzzle.id} className="card recommendation-card">
              <div className="recommendation-media">
                <PuzzleImage puzzle={puzzle} />
              </div>
              <div className="recommendation-body">
                <div className="recommendation-head">
                  <Link
                    to={`/catalog/${puzzle.id}`}
                    className="recommendation-title"
                  >
                    {puzzle.title}
                  </Link>
                  <span className="chip" data-testid="verified-badge">
                    {puzzle.verified ? "Verified" : "Unverified"}
                  </span>
                  {packChipLabel(puzzle) ? (
                    <span className="chip">{packChipLabel(puzzle)}</span>
                  ) : null}
                </div>
                <p className="item-card-meta">
                  {puzzle.brand} · {puzzle.piece_count.toLocaleString()} pieces
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}

      {entries && entries.total > PAGE_SIZE ? (
        <div className="pagination-row">
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={page === 0}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            ‹ Prev
          </button>
          <span className="muted">
            {firstShown.toLocaleString()}–{lastShown.toLocaleString()} of{" "}
            {entries.total.toLocaleString()}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={lastShown >= entries.total}
            onClick={() => setPage((p) => p + 1)}
          >
            Next ›
          </button>
        </div>
      ) : null}
    </div>
  );
}
