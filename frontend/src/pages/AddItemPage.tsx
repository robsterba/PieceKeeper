import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { ApiError } from "../api/client";
import { getPackByBarcode, uploadPuzzleImage } from "../api/catalog";
import {
  ITEM_STATUSES,
  STATUS_LABELS,
  addItem,
  addPack,
  findDuplicates,
  type DuplicateOut,
  type ItemCreate,
  type ItemStatus,
  type PackAddIn,
} from "../api/collection";
import { StatusBadge } from "../components/StatusBadge";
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
  // Duplicate guard (v0.22): the preflight answer for the current
  // brand+title/barcode, shown until the form changes or the user says
  // "add anyway" (deliberate second copies are legitimate — competitions).
  const [duplicates, setDuplicates] = useState<DuplicateOut[] | null>(null);
  const [dupAck, setDupAck] = useState(false);
  // Multi-puzzle packages (v0.23): one box, several puzzles. The box facts
  // above stay shared; each member row is one puzzle with its own piece
  // count and optional name, and becomes its own item.
  const [isPack, setIsPack] = useState(false);
  const [members, setMembers] = useState<{ piece_count: string; label: string }[]>(
    [],
  );
  const [workspaces, setWorkspaces] = useState<WorkspaceOut[] | null>(null);
  const [addTo, setAddTo] = useState<string | null>(null);
  // Box photo (v0.18): held locally with a preview, uploaded to the catalog
  // entry right after the item is created (the upload endpoint needs a
  // puzzle id; the entry this form creates is the user's own unverified
  // one, so the upload is allowed).
  const [boxFile, setBoxFile] = useState<File | null>(null);
  const [boxPreview, setBoxPreview] = useState<string | null>(null);
  const [urlPreviewBroken, setUrlPreviewBroken] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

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
    // The notice describes what was just typed; a change invalidates it.
    setDuplicates(null);
  }

  // Object URLs are revoked on swap and on unmount so previews never leak.
  useEffect(() => {
    return () => {
      if (boxPreview) URL.revokeObjectURL(boxPreview);
    };
  }, [boxPreview]);

  function onPickBoxPhoto(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ""; // allow re-picking the same file
    if (!file) return;
    if (boxPreview) URL.revokeObjectURL(boxPreview);
    setBoxFile(file);
    try {
      setBoxPreview(URL.createObjectURL(file));
    } catch {
      setBoxPreview(null); // preview is cosmetic; the file still uploads
    }
  }

  function onClearBoxPhoto() {
    if (boxPreview) URL.revokeObjectURL(boxPreview);
    setBoxPreview(null);
    setBoxFile(null);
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

  /** The validated add payload, or null when the form is not saveable (the
   * error is set for the user). Shared by the direct submit and the
   * "add anyway" pass after the duplicate guard. */
  function buildBody(): ItemCreate | null {
    const pieceCount = Number(form.piece_count);
    if (!form.brand.trim() || !form.title.trim() || !Number.isInteger(pieceCount) || pieceCount <= 0) {
      setError("Brand, title, and piece count are required.");
      return null;
    }
    return {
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
  }

  function onPackToggle(checked: boolean) {
    setIsPack(checked);
    setDuplicates(null);
    if (checked && members.length === 0) {
      setMembers([
        { piece_count: "", label: "" },
        { piece_count: "", label: "" },
      ]);
    }
  }

  function updateMember(index: number, key: "piece_count" | "label", value: string) {
    setMembers((current) =>
      current.map((member, i) => (i === index ? { ...member, [key]: value } : member)),
    );
    setDuplicates(null);
  }

  /** Switch a plain add to pack mode when the guard recognized a pack
   * barcode: prefill the members from the catalog when it knows them. */
  async function onSwitchToPack() {
    const barcode = form.barcode.trim();
    setIsPack(true);
    setDuplicates(null);
    setError(null);
    if (barcode) {
      try {
        const rows = await getPackByBarcode(barcode);
        if (rows.length > 0) {
          setMembers(
            rows.map((row) => ({
              piece_count: String(row.piece_count),
              label: row.pack_label ?? "",
            })),
          );
          return;
        }
      } catch {
        // The prefill is a courtesy; blank rows work just as well.
      }
    }
    if (members.length === 0) {
      setMembers([
        { piece_count: "", label: "" },
        { piece_count: "", label: "" },
      ]);
    }
  }

  /** The validated pack payload, or null when the form is not saveable. */
  function buildPackBody(): PackAddIn | null {
    if (!form.brand.trim() || !form.title.trim()) {
      setError("Brand and title are required.");
      return null;
    }
    const counts = members.map((member) => Number(member.piece_count));
    if (
      members.length < 2 ||
      counts.some((count) => !Number.isInteger(count) || count <= 0)
    ) {
      setError("Every puzzle in the box needs a piece count.");
      return null;
    }
    return {
      pack: {
        brand: form.brand.trim(),
        title: form.title.trim(),
        ...(form.barcode.trim() ? { barcode: form.barcode.trim() } : {}),
        ...(form.artist.trim() ? { artist: form.artist.trim() } : {}),
        ...(form.dimensions.trim() ? { dimensions: form.dimensions.trim() } : {}),
        ...(form.image_url.trim() ? { image_url: form.image_url.trim() } : {}),
      },
      members: members.map((member, index) => ({
        piece_count: counts[index],
        ...(member.label.trim() ? { label: member.label.trim() } : {}),
      })),
      status: form.status,
      missing_pieces: Number(form.missing_pieces || 0),
      tags: form.tags.split(",").map((t) => t.trim()).filter(Boolean),
      ...(form.storage_location.trim() ? { storage_location: form.storage_location.trim() } : {}),
      ...(form.notes.trim() ? { notes: form.notes.trim() } : {}),
      ...(form.status === "lent_out" && form.borrower.trim()
        ? { borrower: form.borrower.trim() }
        : {}),
      ...(addTo ? { workspace_id: addTo } : {}),
    };
  }

  /** A pack parked offline syncs as one add per member; the catalog dedupe
   * joins them into the same pack (same barcode, same positions). */
  function packToItemCreates(body: PackAddIn): ItemCreate[] {
    const size = body.members.length;
    return body.members.map((member, index) => ({
      puzzle: {
        brand: body.pack.brand,
        title: body.pack.title,
        piece_count: member.piece_count,
        ...(body.pack.barcode ? { barcode: body.pack.barcode } : {}),
        ...(body.pack.artist ? { artist: body.pack.artist } : {}),
        ...(body.pack.dimensions ? { dimensions: body.pack.dimensions } : {}),
        ...(body.pack.image_url ? { image_url: body.pack.image_url } : {}),
        pack_index: index + 1,
        pack_size: size,
        ...(member.label ? { pack_label: member.label } : {}),
      },
      status: body.status,
      missing_pieces: body.missing_pieces,
      tags: body.tags,
      ...(body.storage_location ? { storage_location: body.storage_location } : {}),
      ...(body.notes ? { notes: body.notes } : {}),
      ...(body.borrower ? { borrower: body.borrower } : {}),
      ...(body.workspace_id ? { workspace_id: body.workspace_id } : {}),
    }));
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const body = isPack ? buildPackBody() : buildBody();
    if (!body) return;
    // Ask before making a second copy (v0.22) — once per form unless the
    // user acknowledges it. A failed check never blocks the add. The pack
    // flow shares the question: a second box is a deliberate duplicate.
    if (!dupAck) {
      const brand = form.brand.trim();
      const title = form.title.trim();
      const barcode = form.barcode.trim();
      setSaving(true);
      try {
        const found = await findDuplicates({
          brand,
          title,
          ...(barcode ? { barcode } : {}),
        });
        if (found.length > 0) {
          setDuplicates(found);
          setSaving(false);
          return;
        }
      } catch {
        // The guard is a courtesy stop, not a gate.
      }
      setSaving(false);
    }
    if (isPack) {
      await savePack(body as PackAddIn);
    } else {
      await saveItem(body as ItemCreate);
    }
  }

  async function savePack(body: PackAddIn) {
    setSaving(true);
    try {
      const items = await addPack(body);
      if (addTo) localStorage.setItem(ADD_TO_KEY, addTo);
      if (boxFile) {
        try {
          // The box photo belongs to every member row.
          await Promise.all(
            items.map((item) => uploadPuzzleImage(item.puzzle.id, boxFile as File)),
          );
        } catch {
          navigate(`/items/${items[0].id}`, { state: { imageUploadFailed: true } });
          return;
        }
      }
      navigate(`/?added=${items.length}`);
    } catch (err) {
      if (isNetworkError(err)) {
        for (const queued of packToItemCreates(body)) enqueueAdd(queued);
        navigate("/?queued=added");
        return;
      }
      setError(err instanceof ApiError ? err.detail : "Could not save the box");
      setSaving(false);
    }
  }

  async function saveItem(body: ItemCreate) {
    setSaving(true);
    try {
      const item = await addItem(body);
      if (addTo) localStorage.setItem(ADD_TO_KEY, addTo);
      if (boxFile) {
        try {
          await uploadPuzzleImage(item.puzzle.id, boxFile);
        } catch {
          // The puzzle is saved; its photo can be re-uploaded from the item
          // page's catalog-entry section. Tell the user instead of failing
          // the whole add.
          navigate(`/items/${item.id}`, { state: { imageUploadFailed: true } });
          return;
        }
      }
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

  // Guard-notice pack awareness (v0.23): when the form's own barcode
  // matched pack members, a single add would be refused server-side — the
  // notice offers the pack flow instead.
  const packMatches = (duplicates ?? []).filter((dup) => dup.pack_size != null);
  const packSize = packMatches[0]?.pack_size ?? 0;
  const packOwned = new Set(packMatches.map((dup) => dup.pack_index)).size;
  const packBarcodeMatch =
    !isPack && form.barcode.trim() !== "" && packMatches.length > 0;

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
              type="text"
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
        {/* Duplicate guard (v0.22): surfaced only when the preflight found
            the same puzzle on the shelves. Open beats retype; "Add anyway"
            covers the deliberate second copy. A pack barcode (v0.23) offers
            the pack flow instead — a single cannot take a pack's barcode. */}
        {duplicates ? (
          <div className="banner banner-info duplicate-notice" role="status" data-testid="duplicate-notice">
            {packBarcodeMatch && !isPack ? (
              <p className="duplicate-line">
                This barcode is a {packSize}-puzzle pack — you own {packOwned} of{" "}
                {packSize}. Add the whole box instead:
              </p>
            ) : (
              <p className="duplicate-line">
                Already on your shelves — the same brand and title
                {form.barcode.trim() ? " (or barcode)" : ""} is in the collection:
              </p>
            )}
            <ul className="moderation-list">
              {duplicates.map((dup) => (
                <li key={dup.id} className="moderation-row">
                  <div>
                    <Link to={`/items/${dup.id}`}>{dup.title}</Link>{" "}
                    <span className="muted">
                      {dup.brand} · {dup.piece_count.toLocaleString()} pieces
                      {dup.pack_size != null
                        ? ` · Part ${dup.pack_index} of ${dup.pack_size}${dup.pack_label ? ` — ${dup.pack_label}` : ""}`
                        : ""}
                    </span>{" "}
                    <StatusBadge status={dup.status} />
                  </div>
                  <Link to={`/items/${dup.id}`} className="btn btn-secondary btn-small">
                    Open
                  </Link>
                </li>
              ))}
            </ul>
            {packBarcodeMatch && !isPack ? (
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => void onSwitchToPack()}
              >
                Add as a pack
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-small"
                disabled={saving}
                onClick={() => {
                  setDupAck(true);
                  const body = isPack ? buildPackBody() : buildBody();
                  if (isPack && body) {
                    void savePack(body as PackAddIn);
                  } else if (body) {
                    void saveItem(body as ItemCreate);
                  }
                }}
              >
                Add anyway — two copies is sometimes exactly right
              </button>
            )}
          </div>
        ) : null}
        <div className="form-row">
          {!isPack ? (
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
          ) : null}
          <label>
            Barcode
            <input value={form.barcode} onChange={(e) => set("barcode", e.target.value)} />
          </label>
        </div>
        {/* Multi-puzzle packages (v0.23): one box, several puzzles. The box
            facts above stay shared; each member is its own puzzle — own
            piece count, own status, own solves. */}
        <div className="pack-block">
          <label className="choice-row">
            <input
              type="checkbox"
              checked={isPack}
              onChange={(e) => onPackToggle(e.target.checked)}
              data-testid="pack-toggle"
            />
            This box contains multiple puzzles
          </label>
          {isPack ? (
            <div className="pack-editor" data-testid="pack-editor">
              <span className="muted">
                Each puzzle in the box gets its own card — piece count and an
                optional name.
              </span>
              {members.map((member, index) => (
                <div className="form-row" key={index}>
                  <label>
                    Pieces *
                    <input
                      type="number"
                      min={1}
                      value={member.piece_count}
                      aria-label={`Pieces for puzzle ${index + 1}`}
                      onChange={(e) => updateMember(index, "piece_count", e.target.value)}
                    />
                  </label>
                  <label>
                    Name (optional)
                    <input
                      value={member.label}
                      placeholder="Cow, lighthouse…"
                      aria-label={`Name for puzzle ${index + 1}`}
                      onChange={(e) => updateMember(index, "label", e.target.value)}
                    />
                  </label>
                  {members.length > 2 ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() =>
                        setMembers((current) => current.filter((_, i) => i !== index))
                      }
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              ))}
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() =>
                  setMembers((current) => [...current, { piece_count: "", label: "" }])
                }
              >
                Add another puzzle
              </button>
            </div>
          ) : null}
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
        {/* Box image (v0.18): snap the box right here — phone cameras offer
            themselves through accept="image/*". The photo is held locally
            with a preview and uploads to the new catalog entry on save; an
            image URL works too (the store-link lookup prefill lands here). */}
        <div className="add-image-block">
          <span className="muted">Box image (optional)</span>
          <div className="form-row">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => fileRef.current?.click()}
            >
              {boxFile ? "Replace photo" : "Pick photo"}
            </button>
            {boxFile ? (
              <button type="button" className="btn btn-secondary" onClick={onClearBoxPhoto}>
                Remove
              </button>
            ) : null}
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => onPickBoxPhoto(e)}
            data-testid="box-photo-input"
          />
          <label>
            Image URL
            <input
              type="text"
              inputMode="url"
              value={form.image_url}
              onChange={(e) => {
                set("image_url", e.target.value);
                setUrlPreviewBroken(false);
              }}
              placeholder="https://… (or add a photo above)"
            />
          </label>
          {boxPreview || (form.image_url.trim() && !urlPreviewBroken) ? (
            <img
              className="add-image-preview"
              src={(boxPreview ?? form.image_url.trim()) as string}
              alt="Box preview"
              data-testid="box-photo-preview"
              onError={() => setUrlPreviewBroken(true)}
            />
          ) : null}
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
