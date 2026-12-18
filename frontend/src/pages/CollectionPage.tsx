import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import {
  ITEM_STATUSES,
  STATUS_LABELS,
  listItems,
  type CollectionItemOut,
} from "../api/collection";
import { ApiError } from "../api/client";
import { ActiveTimerCard } from "../components/ActiveTimerCard";
import { ItemCard } from "../components/ItemCard";
import { MiniCard } from "../components/MiniCard";
import { ItemsTable, type CollectionSort } from "../components/ItemsTable";
import { LoansSummary } from "../components/LoansSummary";
import { SharePanel } from "../components/SharePanel";
import { flushQueue, getQueuedAdds } from "../offline/queue";

const PAGE_SIZE = 24;
const VIEW_KEY = "piecekeeper-collection-view";

/** One box for the piece-count filter (v0.18): "1000" is that exact size,
 * "500–2000" a range, "1500+" a floor, "<500" a ceiling. Anything the user
 * types that does not parse applies no bound, so a typo never silently
 * empties the grid. */
export function parsePiecesFilter(text: string): { min?: number; max?: number } {
  const s = text.replace(/[–—]/g, "-").replace(/≤/g, "<").replace(/\s+/g, "");
  const exact = /^(\d+)$/.exec(s);
  if (exact) return { min: Number(exact[1]), max: Number(exact[1]) };
  const range = /^(\d*)-(\d*)$/.exec(s);
  if (range && (range[1] || range[2])) {
    return {
      ...(range[1] ? { min: Number(range[1]) } : {}),
      ...(range[2] ? { max: Number(range[2]) } : {}),
    };
  }
  const floor = /^(\d+)\+$/.exec(s);
  if (floor) return { min: Number(floor[1]) };
  const ceiling = /^<(\d+)$/.exec(s);
  if (ceiling) return { max: Number(ceiling[1]) };
  return {};
}

export function CollectionPage() {
  const [items, setItems] = useState<CollectionItemOut[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [queuedCount, setQueuedCount] = useState(getQueuedAdds().length);
  const [notice, setNotice] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);

  // Views: image-forward grid (default), the minimized covers grid
  // (v0.9.0, replacing the old compact list), or the table. The choice
  // persists so the collection always opens the way it was left.
  const [view, setView] = useState<"grid" | "mini" | "table">(() => {
    const saved = window.localStorage.getItem(VIEW_KEY);
    if (saved === "mini" || saved === "table") return saved;
    return saved === "list" ? "mini" : "grid"; // legacy list choice
  });

  useEffect(() => {
    window.localStorage.setItem(VIEW_KEY, view);
  }, [view]);

  const [loans, setLoans] = useState<CollectionItemOut[]>([]);

  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [tag, setTag] = useState("");
  // Piece-count filter (v0.9.x) collapsed to one box (v0.18); see
  // parsePiecesFilter for the syntax it accepts.
  const [pieces, setPieces] = useState("");
  const [sort, setSort] = useState<CollectionSort>("created_desc");
  const [offset, setOffset] = useState(0);
  // Filter consolidation (v0.18): status, pieces, tag, and sort live behind
  // one toggle so the bar itself is a search box, the toggle, and the view
  // switch — no more multi-row wraps on phones.
  const [filtersOpen, setFiltersOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const bounds = parsePiecesFilter(pieces);
      const page = await listItems({
        q,
        status,
        tag,
        min_pieces: bounds.min,
        max_pieces: bounds.max,
        sort,
        limit: PAGE_SIZE,
        offset,
      });
      setItems(page.items);
      setTotal(page.total);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not load the collection");
    } finally {
      setLoading(false);
    }
  }, [q, status, tag, pieces, sort, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  // Loans summary (v0.5.0): spans the whole collection regardless of the
  // active filters/paging, so it gets its own small fetch.
  useEffect(() => {
    let cancelled = false;
    listItems({ status: "lent_out", limit: 100 })
      .then((page) => {
        if (!cancelled) setLoans(page.items);
      })
      .catch(() => {
        if (!cancelled) setLoans([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Offline adds (plan §12): flush on mount and whenever the browser
  // reports connectivity; the banner shows what is still waiting.
  const syncQueue = useCallback(async () => {
    if (!getQueuedAdds().length) return;
    const outcome = await flushQueue();
    setQueuedCount(outcome.pending.length);
    if (outcome.synced.length) {
      setNotice(`${outcome.synced.length} offline add${outcome.synced.length > 1 ? "s" : ""} synced.`);
      await load();
    }
    if (outcome.rejected.length) {
      setNotice(`${outcome.rejected.length} queued add${outcome.rejected.length > 1 ? "s" : ""} could not be saved and were dropped.`);
    }
  }, [load]);

  useEffect(() => {
    const onOnline = () => void syncQueue();
    void syncQueue();
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [syncQueue]);

  const hasFilters = q !== "" || status !== "" || tag !== "" || pieces !== "";
  const activeFilters = (status ? 1 : 0) + (tag ? 1 : 0) + (pieces ? 1 : 0);
  const page = Math.floor(offset / PAGE_SIZE) + 1;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Collection</h1>
        <div className="page-actions">
          <Link to="/stats" className="btn btn-secondary">
            Stats
          </Link>
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={sharing}
            onClick={() => setSharing((open) => !open)}
          >
            Share
          </button>
          <Link to="/items/new" className="btn">
            Add puzzle
          </Link>
        </div>
      </div>

      {sharing ? <SharePanel kind="collection" /> : null}

      {queuedCount > 0 ? (
        <p className="banner banner-info" data-testid="queued-banner">
          {queuedCount} add{queuedCount > 1 ? "s" : ""} waiting to sync — will
          send automatically when you are back online.
        </p>
      ) : null}

      <ActiveTimerCard />
      <LoansSummary items={loans} />
      {notice ? (
        <p className="banner banner-ok" role="status">
          {notice}
        </p>
      ) : null}

      {/* One compact bar (v0.18): search, the collapsed Filters sheet, and
          the view switch. Status, pieces, tag, and sort live in the sheet. */}
      <div className="filter-bar">
        <input
          type="search"
          placeholder="Search brand, title, artist…"
          value={q}
          onChange={(event) => setQ(event.target.value)}
          aria-label="Search collection"
        />
        <button
          type="button"
          className={`btn btn-secondary btn-small filter-toggle${filtersOpen ? " active" : ""}`}
          aria-expanded={filtersOpen}
          aria-controls="collection-filters"
          onClick={() => setFiltersOpen((open) => !open)}
        >
          Filters{activeFilters ? ` (${activeFilters})` : ""}
        </button>
        <div className="view-toggle" role="group" aria-label="Collection view">
          <button
            type="button"
            className={`btn btn-secondary btn-small${view === "grid" ? " active" : ""}`}
            aria-pressed={view === "grid"}
            onClick={() => setView("grid")}
          >
            Grid
          </button>
          <button
            type="button"
            className={`btn btn-secondary btn-small${view === "mini" ? " active" : ""}`}
            aria-pressed={view === "mini"}
            onClick={() => setView("mini")}
          >
            Covers
          </button>
          <button
            type="button"
            className={`btn btn-secondary btn-small${view === "table" ? " active" : ""}`}
            aria-pressed={view === "table"}
            onClick={() => setView("table")}
          >
            Table
          </button>
        </div>

        {filtersOpen ? (
          <>
            {/* Transparent layer: any tap outside the sheet closes it. */}
            <div
              className="filters-backdrop"
              aria-hidden="true"
              onClick={() => setFiltersOpen(false)}
            />
            <div
              className="filters-pop"
              id="collection-filters"
              role="group"
              aria-label="Collection filters"
            >
              <label>
                Status
                <select value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">All statuses</option>
                  {ITEM_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {STATUS_LABELS[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Pieces
                <input
                  type="text"
                  placeholder="1000 · 500–2000 · 1500+ · <500"
                  value={pieces}
                  onChange={(e) => setPieces(e.target.value)}
                />
              </label>
              <label>
                Tag
                <input
                  type="text"
                  placeholder="Tag"
                  value={tag}
                  onChange={(e) => setTag(e.target.value)}
                />
              </label>
              <label>
                Sort
                <select value={sort} onChange={(e) => setSort(e.target.value as CollectionSort)}>
                  <option value="created_desc">Newest first</option>
                  <option value="created_asc">Oldest first</option>
                  <option value="title_asc">Title A-Z</option>
                  <option value="pieces_desc">Most pieces</option>
                  <option value="pieces_asc">Fewest pieces</option>
                </select>
              </label>
              {activeFilters ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  onClick={() => {
                    setStatus("");
                    setTag("");
                    setPieces("");
                  }}
                >
                  Clear filters
                </button>
              ) : null}
            </div>
          </>
        ) : null}
      </div>

      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {loading && items.length === 0 ? <p className="empty-state">Loading…</p> : null}

      {!loading && items.length === 0 ? (
        <div className="empty-state">
          <p>
            {hasFilters
              ? "Nothing matches those filters."
              : "Your collection is empty. Add your first puzzle — it takes under 30 seconds."}
          </p>
          {!hasFilters ? (
            <Link to="/items/new" className="btn">
              Add puzzle
            </Link>
          ) : null}
        </div>
      ) : null}

      {view === "table" ? (
        <ItemsTable items={items} sort={sort} onSortChange={setSort} />
      ) : view === "mini" ? (
        <div className="collection-grid view-mini">
          {items.map((item) => (
            <MiniCard key={item.id} item={item} />
          ))}
        </div>
      ) : (
        <div className="collection-grid view-grid">
          {items.map((item) => (
            <ItemCard key={item.id} item={item} />
          ))}
        </div>
      )}

      {total > PAGE_SIZE ? (
        <div className="pagination">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
          >
            Previous
          </button>
          <span className="muted">
            Page {page} of {pages}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={offset + PAGE_SIZE >= total}
            onClick={() => setOffset(offset + PAGE_SIZE)}
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}
