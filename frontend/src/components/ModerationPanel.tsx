import { useEffect, useState } from "react";

import { ApiError } from "../api/client";
import {
  confirmPuzzle,
  dismissFlag,
  listDuplicates,
  listFlags,
  listPuzzleCollections,
  mergePuzzle,
  searchPuzzles,
  type DuplicateGroupOut,
  type FlagListOut,
  type PuzzleCollectionOut,
  type PuzzleOut,
  type PuzzleSearchOut,
} from "../api/catalog";
import { PuzzleEditForm } from "./PuzzleEditForm";

const PAGE_SIZE = 50;

/** Superuser catalog moderation (plan §12 Phase 4): triage flags and merge
 * duplicate catalog entries. v0.2.0 added the catalog management view.
 * v0.11.0 scales it to tens of thousands of entries: the unverified queue
 * is the default (that is the work), All + search reaches everything, pages
 * of 50 keep the list scrollable, verify happens in place, and expanding a
 * row shows the collections that reference it — the blast radius of an
 * edit (trusted fixes apply to every collection that shares the puzzle). */
export function ModerationPanel() {
  const [flags, setFlags] = useState<FlagListOut[] | null>(null);
  const [groups, setGroups] = useState<DuplicateGroupOut[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [page, setPage] = useState(0);
  const [entries, setEntries] = useState<PuzzleSearchOut | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [collections, setCollections] = useState<
    Record<string, PuzzleCollectionOut[]>
  >({});

  async function load() {
    try {
      const [flagList, duplicateGroups] = await Promise.all([listFlags(), listDuplicates()]);
      setFlags(flagList);
      setGroups(duplicateGroups);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not load moderation data");
      setFlags([]);
      setGroups([]);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // Any filter change returns to the first page.
  useEffect(() => {
    setPage(0);
  }, [query, showAll]);

  // Catalog browse: the unverified queue by default, filtered while typing.
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchPuzzles(query, {
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        verified: showAll ? undefined : false,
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
  }, [query, showAll, page]);

  async function onDismiss(flagId: string) {
    setBusyId(flagId);
    setError(null);
    try {
      await dismissFlag(flagId);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not dismiss the flag");
    } finally {
      setBusyId(null);
    }
  }

  async function onMerge(duplicateId: string, intoId: string) {
    setBusyId(duplicateId);
    setError(null);
    try {
      await mergePuzzle(duplicateId, intoId);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not merge the entries");
    } finally {
      setBusyId(null);
    }
  }

  function onEntrySaved(saved: PuzzleOut) {
    setEntries((current) =>
      current
        ? {
            ...current,
            items: current.items.map((p) => (p.id === saved.id ? saved : p)),
          }
        : current,
    );
    setEditingId(null);
  }

  async function onVerify(puzzle: PuzzleOut) {
    setVerifyingId(puzzle.id);
    setError(null);
    try {
      const updated = await confirmPuzzle(puzzle.id);
      if (showAll) {
        setEntries((current) =>
          current
            ? {
                ...current,
                items: current.items.map((p) => (p.id === updated.id ? updated : p)),
              }
            : current,
        );
      } else {
        // The verified entry leaves the queue; the count follows it out.
        setEditingId(null);
        setEntries((current) =>
          current
            ? {
                total: Math.max(0, current.total - 1),
                items: current.items.filter((p) => p.id !== updated.id),
              }
            : current,
        );
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not verify the entry");
    } finally {
      setVerifyingId(null);
    }
  }

  function onToggleEdit(puzzle: PuzzleOut) {
    const opening = editingId !== puzzle.id;
    setEditingId(opening ? puzzle.id : null);
    if (opening && !collections[puzzle.id]) {
      listPuzzleCollections(puzzle.id)
        .then((rows) =>
          setCollections((current) => ({ ...current, [puzzle.id]: rows })),
        )
        .catch(() =>
          setCollections((current) => ({ ...current, [puzzle.id]: [] })),
        );
    }
  }

  const firstShown = page * PAGE_SIZE + 1;
  const lastShown = page * PAGE_SIZE + (entries?.items.length ?? 0);

  return (
    <div className="card settings-section" data-testid="moderation-panel">
      <h2>Moderation</h2>
      <p className="form-hint">
        Community catalog triage: flagged entries and duplicate catalog rows.
        Merging moves items and solve history to the kept entry.
      </p>

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      <h3>Flagged entries</h3>
      {flags === null ? (
        <p className="muted">Loading…</p>
      ) : flags.length === 0 ? (
        <p className="muted">No open flags.</p>
      ) : (
        <ul className="moderation-list">
          {flags.map(({ flag, puzzle }) => (
            <li key={flag.id} className="moderation-row">
              <div>
                <strong>{puzzle.brand}</strong> — {puzzle.title} ({puzzle.piece_count} pieces)
                <div className="muted">{flag.reason}</div>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => void onDismiss(flag.id)}
                disabled={busyId === flag.id}
              >
                Dismiss
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3>Duplicate catalog entries</h3>
      {groups === null ? (
        <p className="muted">Loading…</p>
      ) : groups.length === 0 ? (
        <p className="muted">No duplicates found.</p>
      ) : (
        groups.map((group, index) => (
          <div key={`${group.brand}-${group.title}-${index}`} className="moderation-group">
            <p>
              <strong>{group.brand}</strong> — {group.title} ({group.piece_count} pieces)
            </p>
            <ul className="moderation-list">
              {group.puzzles.slice(1).map((puzzle) => (
                <li key={puzzle.id} className="moderation-row">
                  <div className="muted">
                    Duplicate {puzzle.barcode ? `(${puzzle.barcode})` : "(no barcode)"}{" "}
                    — merge into the first entry
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => void onMerge(puzzle.id, group.puzzles[0].id)}
                    disabled={busyId === puzzle.id}
                  >
                    {busyId === puzzle.id ? "Merging…" : "Merge"}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}

      <h3>Catalog entries</h3>
      <div className="catalog-controls">
        <div className="chip-row" role="group" aria-label="Catalog filter">
          <button
            type="button"
            className="chip chip-toggle"
            aria-pressed={!showAll}
            onClick={() => setShowAll(false)}
          >
            Unverified
          </button>
          <button
            type="button"
            className="chip chip-toggle"
            aria-pressed={showAll}
            data-testid="filter-all"
            onClick={() => setShowAll(true)}
          >
            All
          </button>
        </div>
        <input
          type="search"
          placeholder="Search brand, title, or artist"
          aria-label="Search catalog entries"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <p className="form-hint catalog-count">
        {entries === null
          ? "Loading…"
          : `${entries.total.toLocaleString()} ${showAll ? "entries" : "unverified"}`}
      </p>

      {entries === null ? (
        <p className="muted">Loading…</p>
      ) : entries.items.length === 0 ? (
        <p className="muted">
          {query.trim()
            ? showAll
              ? "No catalog entries found."
              : "No unverified entries match."
            : showAll
              ? "No catalog entries yet."
              : "No unverified entries — the triage queue is clear."}
        </p>
      ) : (
        <ul className="moderation-list">
          {entries.items.map((puzzle) => (
            <li key={puzzle.id}>
              <div className="moderation-row">
                <div className="moderation-entry">
                  <strong>{puzzle.brand}</strong> — {puzzle.title} (
                  {puzzle.piece_count.toLocaleString()} pieces)
                  <div className="muted">
                    {puzzle.verified ? "Verified" : "Unverified"}
                    {puzzle.barcode ? ` · ${puzzle.barcode}` : ""}
                  </div>
                </div>
                <div className="moderation-actions">
                  {puzzle.verified ? null : (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => void onVerify(puzzle)}
                      disabled={verifyingId === puzzle.id}
                    >
                      {verifyingId === puzzle.id ? "Verifying…" : "Verify"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => onToggleEdit(puzzle)}
                  >
                    {editingId === puzzle.id ? "Close" : "Edit"}
                  </button>
                </div>
              </div>
              {editingId === puzzle.id ? (
                <>
                  <PuzzleEditForm puzzle={puzzle} onSaved={onEntrySaved} />
                  <div className="moderation-collections">
                    <h4>In collections</h4>
                    {collections[puzzle.id] === undefined ? (
                      <p className="muted">Loading…</p>
                    ) : collections[puzzle.id].length === 0 ? (
                      <p className="muted">
                        No collection holds this puzzle yet.
                      </p>
                    ) : (
                      <ul>
                        {collections[puzzle.id].map((row) => (
                          <li key={row.workspace_id}>
                            {row.workspace_name} · {row.item_count}{" "}
                            {row.item_count === 1 ? "item" : "items"}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </>
              ) : null}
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
