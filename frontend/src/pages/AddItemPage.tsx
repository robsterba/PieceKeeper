import { useEffect, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { ApiError } from "../api/client";
import {
  ITEM_STATUSES,
  STATUS_LABELS,
  addItem,
  type ItemCreate,
  type ItemStatus,
} from "../api/collection";
import { listWorkspaces, type WorkspaceOut } from "../api/workspaces";
import { lookupUrl, type UrlLookupOut } from "../api/urlIngest";
import { enqueueAdd, isNetworkError } from "../offline/queue";
import { SuggestionLists, SUGGESTION_IDS } from "../components/SuggestionLists";
import { useSuggestions } from "../hooks/useSuggestions";

const EMPTY = {
  brand: "",
  title: "",
  piece_count: "",
  artist: "",
  dimensions: "",
  barcode: "",
  image_url: "",
  status: "unopened" as ItemStatus,
  storage_location: "",
  missing_pieces: "0",
  notes: "",
  tags: "",
  borrower: "",
};

const URL_MISS_REASONS: Record<string, string> = {
  timeout: "That page took too long to load.",
  blocked: "That store blocked the request — big marketplaces often do.",
  not_html: "That link is not a product page.",
};

const ADD_TO_KEY = "piecekeeper-add-to";

type UrlState = "idle" | "fetching" | "found" | "miss";

/** Where new puzzles land: the remembered choice if still valid, else the
 * first household, else the user's own shelf. Never a workspace they were
 * merely invited into (e.g. the admin's personal workspace — it sorts
 * first in the list and must not capture the default). */
function pickDefaultWorkspace(workspaces: WorkspaceOut[]): string {
  const remembered = localStorage.getItem(ADD_TO_KEY);
  if (remembered && workspaces.some((w) => w.id === remembered)) return remembered;
  const household = workspaces.find((w) => w.is_shared);
  if (household) return household.id;
  return workspaces.find((w) => w.is_personal)?.id ?? workspaces[0]?.id ?? "";
}

/** Map a URL lookup onto the form fields — shared by the inline store-URL
 * field and the Quick Add handoff (router state). Found at a store: the
 * natural landing status is wishlist. */
function applyLookup(current: typeof EMPTY, out: UrlLookupOut): typeof EMPTY {
  return {
    ...current,
    brand: out.brand ?? current.brand,
    title: out.title ?? current.title,
    piece_count:
      out.piece_count != null ? String(out.piece_count) : current.piece_count,
    artist: out.artist ?? current.artist,
    dimensions: out.dimensions ?? current.dimensions,
    barcode: out.barcode ?? current.barcode,
    image_url: out.image_url ?? current.image_url,
    status: "wishlist" as ItemStatus,
  };
}

/** Add a puzzle: brand, title, and piece count carry the flow; the rest is optional. */
export function AddItemPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const suggestions = useSuggestions();
  const [searchParams] = useSearchParams();
  // Prefill from the scan flow (plan §6 step 5): a looked-up barcode rides
  // along in the query string so manual entry never retypes it. Quick Add
  // (v0.9.x) hands a fetched store page over as router state the same way.
  const prefill = (location.state as { prefill?: UrlLookupOut } | null)?.prefill;
  const [form, setForm] = useState(() => {
    const base = { ...EMPTY, barcode: searchParams.get("barcode") ?? "" };
    return prefill && prefill.status === "found" ? applyLookup(base, prefill) : base;
  });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceOut[] | null>(null);
  const [addTo, setAddTo] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listWorkspaces()
      .then((all) => {
        if (cancelled) return;
        setWorkspaces(all);
        setAddTo(pickDefaultWorkspace(all));
      })
      .catch(() => {
        if (!cancelled) setWorkspaces([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function onAddToChange(workspaceId: string) {
    setAddTo(workspaceId);
    localStorage.setItem(ADD_TO_KEY, workspaceId);
  }

  // Add-by-URL (build brief): paste a store link, prefill as an unverified
  // hint. A miss is normal and never blocks manual entry.
  const [storeUrl, setStoreUrl] = useState("");
  const [urlState, setUrlState] = useState<UrlState>(prefill?.status === "found" ? "found" : "idle");
  const [urlBanner, setUrlBanner] = useState<{ kind: "ok" | "info"; text: string } | null>(
    prefill?.status === "found"
      ? { kind: "ok", text: "Details pulled from the store link — check them and save." }
      : null,
  );

  function set<K extends keyof typeof EMPTY>(key: K, value: (typeof EMPTY)[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  async function onFetchUrl() {
    const url = storeUrl.trim();
    if (!url || urlState === "fetching") return;
    setUrlState("fetching");
    setUrlBanner(null);
    setError(null);
    try {
      const out = await lookupUrl(url);
      if (out.status === "found") {
        setForm((current) => applyLookup(current, out));
        setUrlState("found");
        setUrlBanner({
          kind: "ok",
          text: out.catalog_match
            ? `Matched a catalog entry: ${out.catalog_match.brand} — ${out.catalog_match.title}. Details prefilled — check and save.`
            : `Details pulled from ${out.domain} — check them and save.`,
        });
      } else {
        setUrlState("miss");
        setUrlBanner({
          kind: "info",
          text: `${URL_MISS_REASONS[out.reason ?? ""] ?? "Could not read that page."} Add the puzzle manually below.`,
        });
      }
    } catch (err) {
      setUrlState("miss");
      setUrlBanner({
        kind: "info",
        text:
          err instanceof ApiError
            ? err.detail
            : "Could not read that page. Add the puzzle manually below.",
      });
    }
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const pieceCount = Number(form.piece_count);
    if (!form.brand.trim() || !form.title.trim() || !Number.isInteger(pieceCount) || pieceCount <= 0) {
      setError("Brand, title, and piece count are required.");
      return;
    }
    const body: ItemCreate = {
      puzzle: {
        brand: form.brand.trim(),
        title: form.title.trim(),
        piece_count: pieceCount,
        ...(form.artist.trim() ? { artist: form.artist.trim() } : {}),
        ...(form.dimensions.trim() ? { dimensions: form.dimensions.trim() } : {}),
        ...(form.barcode.trim() ? { barcode: form.barcode.trim() } : {}),
        ...(form.image_url.trim() ? { image_url: form.image_url.trim() } : {}),
      },
      status: form.status,
      missing_pieces: Number(form.missing_pieces || 0),
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      ...(form.storage_location.trim() ? { storage_location: form.storage_location.trim() } : {}),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
      ...(form.status === "lent_out" && form.borrower.trim()
        ? { borrower: form.borrower.trim() }
        : {}),
      // Household (v0.8.0): which shelf this lands on. Omitted while the
      // workspaces are still loading; the backend defaults to personal.
      ...(addTo ? { workspace_id: addTo } : {}),
    };
    setSaving(true);
    try {
      const item = await addItem(body);
      if (addTo) localStorage.setItem(ADD_TO_KEY, addTo);
      navigate(`/items/${item.id}`);
    } catch (err) {
      if (isNetworkError(err)) {
        // Offline (plan §12): park the add and let the collection page sync
        // it when connectivity returns.
        enqueueAdd(body);
        navigate("/?queued=added");
        return;
      }
      setError(err instanceof ApiError ? err.detail : "Could not save the puzzle");
      setSaving(false);
    }
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <h1>Add puzzle</h1>
      </div>
      <form className="card form-stack" onSubmit={onSubmit}>
        <SuggestionLists suggestions={suggestions} />
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}

        <label>
          Paste a store link (optional)
          <div className="form-row">
            <input
              type="url"
              inputMode="url"
              value={storeUrl}
              onChange={(e) => setStoreUrl(e.target.value)}
              onKeyDown={(e) => {
                // Enter fetches the link, never submits the add form.
                if (e.key === "Enter") {
                  e.preventDefault();
                  void onFetchUrl();
                }
              }}
              placeholder="https://www.puzzlewarehouse.com/p/…"
              data-testid="store-url"
            />
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onFetchUrl()}
              disabled={urlState === "fetching" || !storeUrl.trim()}
              data-testid="fetch-url"
            >
              {urlState === "fetching" ? "Fetching…" : "Fetch details"}
            </button>
          </div>
        </label>
        {urlBanner ? (
          <p
            className={`banner ${urlBanner.kind === "ok" ? "banner-ok" : "banner-info"}`}
            role="status"
            data-testid="url-banner"
          >
            {urlBanner.text}
          </p>
        ) : null}

        {/* Household (v0.8.0): pick the shelf. Offered only when there is a
            real household — memberships in other personal workspaces stay
            out of the picker. */}
        {workspaces && workspaces.some((w) => w.is_shared) ? (
          <label>
            Add to
            <select
              value={addTo ?? ""}
              onChange={(e) => onAddToChange(e.target.value)}
              data-testid="add-to"
            >
              {workspaces
                .filter((workspace) => workspace.is_personal || workspace.is_shared)
                .map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.is_personal ? "My collection" : workspace.name}
                  </option>
                ))}
            </select>
          </label>
        ) : null}

        <label>
          Brand *
          <input
            value={form.brand}
            onChange={(e) => set("brand", e.target.value)}
            placeholder="Ravensburger"
            autoFocus
          />
        </label>
        <label>
          Title *
          <input
            value={form.title}
            onChange={(e) => set("title", e.target.value)}
            placeholder="Blossom Bounty"
          />
        </label>
        <div className="form-row">
          <label>
            Pieces *
            <input
              type="number"
              min={1}
              value={form.piece_count}
              onChange={(e) => set("piece_count", e.target.value)}
              placeholder="1000"
            />
          </label>
          <label>
            Barcode
            <input value={form.barcode} onChange={(e) => set("barcode", e.target.value)} />
          </label>
        </div>
        <div className="form-row">
          <label>
            Artist
            <input value={form.artist} onChange={(e) => set("artist", e.target.value)} />
          </label>
          <label>
            Finished size
            <input
              value={form.dimensions}
              onChange={(e) => set("dimensions", e.target.value)}
              placeholder="70 x 50 cm"
            />
          </label>
        </div>
        <div className="form-row">
          <label>
            Status
            <select value={form.status} onChange={(e) => set("status", e.target.value as ItemStatus)}>
              {ITEM_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Storage location
            <input
              value={form.storage_location}
              onChange={(e) => set("storage_location", e.target.value)}
              placeholder="Shelf A, bin 3"
              list={SUGGESTION_IDS.locations}
            />
          </label>
        </div>
        {form.status === "lent_out" ? (
          <label>
            Lent to *
            <input
              value={form.borrower}
              onChange={(e) => set("borrower", e.target.value)}
              list={SUGGESTION_IDS.borrowers}
            />
          </label>
        ) : null}
        <div className="form-row">
          <label>
            Missing pieces
            <input
              type="number"
              min={0}
              value={form.missing_pieces}
              onChange={(e) => set("missing_pieces", e.target.value)}
            />
          </label>
        </div>
        <label>
          Tags (comma-separated)
          <input
            value={form.tags}
            onChange={(e) => set("tags", e.target.value)}
            placeholder="flowers, spring"
            list={SUGGESTION_IDS.tags}
          />
        </label>
        <label>
          Notes
          <textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} />
        </label>

        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={() => navigate("/")}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={saving}>
            {saving ? "Saving…" : "Add to collection"}
          </button>
        </div>
      </form>
    </div>
  );
}
