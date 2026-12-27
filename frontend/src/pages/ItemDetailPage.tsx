import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { confirmPuzzle } from "../api/catalog";
import { ApiError } from "../api/client";
import {
  ITEM_STATUSES,
  MODE_LABELS,
  STATUS_LABELS,
  deleteCompletion,
  deleteItem,
  formatDuration,
  getItem,
  listCompletions,
  listPackSiblings,
  setRating,
  updateItem,
  type CollectionItemOut,
  type CompletionOut,
  type ItemStatus,
} from "../api/collection";
import { CompletionPhotos } from "../components/CompletionPhotos";
import { CompletedBy } from "../components/CompletedBy";
import { PuzzleEditForm } from "../components/PuzzleEditForm";
import { PuzzleImage } from "../components/PuzzleImage";
import { ReshelvePrompt } from "../components/ReshelvePrompt";
import { StatusBadge } from "../components/StatusBadge";
import { SuggestionLists, SUGGESTION_IDS } from "../components/SuggestionLists";
import { useSuggestions } from "../hooks/useSuggestions";
import { getReshelvePromptEnabled } from "../prefs";

export function ItemDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const suggestions = useSuggestions();
  // v0.18: the add form passes this after a saved puzzle whose box photo
  // failed to upload — the puzzle must not look lost.
  const [imageNotice, setImageNotice] = useState(
    () => (location.state as { imageUploadFailed?: boolean } | null)?.imageUploadFailed ?? false,
  );
  const [item, setItem] = useState<CollectionItemOut | null>(null);
  const [completions, setCompletions] = useState<CompletionOut[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [borrower, setBorrower] = useState("");
  const [storage, setStorage] = useState("");
  const [saving, setSaving] = useState(false);
  const [editingPuzzle, setEditingPuzzle] = useState(false);
  const [verifying, setVerifying] = useState(false);
  // The acquired-from-wishlist flow (v0.22): after the status lands, the
  // reshelve prompt asks where the new puzzle goes.
  const [reshelveItem, setReshelveItem] = useState<CollectionItemOut | null>(null);
  // Pack siblings (v0.23): the user's other puzzles from the same box,
  // fetched only for pack members.
  const [siblings, setSiblings] = useState<CollectionItemOut[]>([]);

  const reload = useCallback(async () => {
    if (!id) return;
    setError(null);
    try {
      const [fetched, solved] = await Promise.all([
        getItem(id),
        listCompletions(id),
      ]);
      setItem(fetched);
      setCompletions(solved);
      setBorrower(fetched.borrower ?? "");
      setStorage(fetched.storage_location ?? "");
      if (fetched.puzzle.pack_index != null) {
        listPackSiblings(fetched.id)
          .then(setSiblings)
          .catch(() => setSiblings([]));
      } else {
        setSiblings([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not load the puzzle");
    }
  }, [id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Clear the one-time notice from history state so reloads/back don't
  // resurrect it; the local copy above already carries it for this view.
  useEffect(() => {
    if ((location.state as { imageUploadFailed?: boolean } | null)?.imageUploadFailed) {
      void navigate(location.pathname, { replace: true });
    }
  }, [location.state, location.pathname, navigate]);

  async function changeStatus(next: ItemStatus) {
    if (!item) return;
    setStatusError(null);
    if (next === "lent_out" && !borrower.trim()) {
      setStatusError("Who is borrowing it? A lender name is required.");
      return;
    }
    setSaving(true);
    try {
      const updated = await updateItem(item.id, {
        status: next,
        ...(next === "lent_out" ? { borrower: borrower.trim() } : {}),
      });
      setItem(updated);
      setBorrower(updated.borrower ?? "");
      // (v0.22) traded-away clears the shelf server-side; the input must
      // follow the fresh item, not keep the stale location.
      setStorage(updated.storage_location ?? "");
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.detail : "Could not update the status");
    } finally {
      setSaving(false);
    }
  }

  /** Wishlist → owned (v0.22): one tap moves the puzzle onto the shelf
   * (status unopened) and the reshelve prompt captures where it landed. */
  async function onAcquired() {
    if (!item) return;
    setStatusError(null);
    setSaving(true);
    try {
      const updated = await updateItem(item.id, { status: "unopened" });
      setItem(updated);
      if (getReshelvePromptEnabled()) setReshelveItem(updated);
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.detail : "Could not update the status");
    } finally {
      setSaving(false);
    }
  }

  async function onSaveBorrower() {
    if (!item) return;
    setStatusError(null);
    if (!borrower.trim()) {
      setStatusError("A lender name is required while the puzzle is lent out.");
      return;
    }
    setSaving(true);
    try {
      setItem(await updateItem(item.id, { borrower: borrower.trim() }));
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.detail : "Could not save the lender");
    } finally {
      setSaving(false);
    }
  }

  async function onSaveStorage() {
    if (!item) return;
    setStatusError(null);
    setSaving(true);
    try {
      // Empty clears the location: puzzles move around, and "nowhere
      // special" is a valid state after a lending or a trade.
      setItem(await updateItem(item.id, { storage_location: storage.trim() || null }));
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.detail : "Could not save the storage location");
    } finally {
      setSaving(false);
    }
  }

  // Admin verification (v0.9.2): superusers may verify any unverified
  // catalog entry right from the item page — the admin's word counts.
  async function onVerifyEntry() {
    if (!item) return;
    setVerifying(true);
    setStatusError(null);
    try {
      await confirmPuzzle(item.puzzle.id);
      await reload();
    } catch (err) {
      setStatusError(err instanceof ApiError ? err.detail : "Could not verify the entry");
    } finally {
      setVerifying(false);
    }
  }

  async function onSaveTags(tagsText: string) {
    if (!item) return;
    const tags = tagsText.split(",").map((t) => t.trim()).filter(Boolean);
    setItem(await updateItem(item.id, { tags }));
  }

  async function onDelete() {
    if (!item) return;
    if (!window.confirm(`Remove "${item.puzzle.title}" from your collection?`)) return;
    await deleteItem(item.id);
    navigate("/");
  }

  // Personal rating (v0.16): your own 1-5 enjoyment of the puzzle, kept
  // private per member like times. Optimistic set/clear, reload on failure.
  async function onRate(next: number | null) {
    if (!item) return;
    const prior = item.your_rating;
    if (next === prior) return;
    setItem({ ...item, your_rating: next });
    try {
      await setRating(item.id, next);
    } catch (err) {
      setItem({ ...item, your_rating: prior });
      setStatusError(err instanceof ApiError ? err.detail : "Could not save the rating");
    }
  }

  async function onDeleteCompletion(completionId: string) {
    await deleteCompletion(completionId);
    void reload();
  }

  if (error && !item) {
    return (
      <div className="page">
        <p className="form-error" role="alert">{error}</p>
        <Link to="/" className="btn btn-secondary">Back to collection</Link>
      </div>
    );
  }
  if (!item) return <div className="page"><p className="empty-state">Loading…</p></div>;

  const completable = item.status !== "wishlist" && item.status !== "traded_away";

  return (
    <div className="page page-narrow">
      <SuggestionLists suggestions={suggestions} />
      {imageNotice ? (
        <p className="form-error" role="alert" data-testid="image-upload-notice">
          The puzzle saved, but its box photo did not upload — retry from the
          Catalog entry section below.
          <button
            type="button"
            className="star-clear"
            onClick={() => setImageNotice(false)}
            style={{ marginLeft: 8 }}
          >
            Dismiss
          </button>
        </p>
      ) : null}
      <div className="page-head">
        <div>
          <Link to="/" className="back-link">Collection</Link>
          <h1>{item.puzzle.title}</h1>
          <StatusBadge status={item.status} />
          {item.completed_at != null && item.status !== "completed" ? (
            <span className="chip" data-testid="completed-record-chip">
              Completed{" "}
              {new Date(`${item.completed_at}T00:00:00`).toLocaleDateString(undefined, {
                month: "short",
                year: "numeric",
              })}
            </span>
          ) : null}
          {item.puzzle.pack_index != null ? (
            <span className="chip" data-testid="pack-chip">
              Part {item.puzzle.pack_index} of {item.puzzle.pack_size}
            </span>
          ) : null}
          {item.puzzle.pack_label ? (
            <span className="chip">{item.puzzle.pack_label}</span>
          ) : null}
        </div>
        <div className="page-actions">
          {item.status === "wishlist" ? (
            <button
              type="button"
              className="btn"
              disabled={saving}
              data-testid="acquired"
              onClick={() => void onAcquired()}
            >
              I bought this
            </button>
          ) : null}
          {completable ? (
            <>
              <Link to="/timer" className="btn btn-secondary">
                Time this solve
              </Link>
              <Link to={`/items/${item.id}/log`} className="btn">
                Log completion
              </Link>
            </>
          ) : null}
          <button type="button" className="btn btn-secondary" onClick={() => void onDelete()}>
            Remove
          </button>
        </div>
      </div>

      {reshelveItem ? (
        <ReshelvePrompt
          item={reshelveItem}
          onDone={() => {
            setReshelveItem(null);
            void reload();
          }}
        />
      ) : null}

      <div className="card form-stack">
        <PuzzleImage puzzle={item.puzzle} />
        <div className="detail-grid">
          <div><span className="muted">Brand</span><span>{item.puzzle.brand}</span></div>
          <div><span className="muted">Pieces</span><span>{item.puzzle.piece_count.toLocaleString()}</span></div>
          {item.puzzle.artist ? (
            <div><span className="muted">Artist</span><span>{item.puzzle.artist}</span></div>
          ) : null}
          {item.puzzle.dimensions ? (
            <div><span className="muted">Finished size</span><span>{item.puzzle.dimensions}</span></div>
          ) : null}
          {item.puzzle.barcode ? (
            <div><span className="muted">Barcode</span><span>{item.puzzle.barcode}</span></div>
          ) : null}
          <div className="detail-rating">
            <span className="muted">Your rating</span>
            <div className="star-picker" role="group" aria-label="Your rating of this puzzle">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className={n <= (item.your_rating ?? 0) ? "star star-filled" : "star"}
                  aria-label={`${n} of 5`}
                  onClick={() => void onRate(n)}
                >
                  ★
                </button>
              ))}
              {item.your_rating ? (
                <button type="button" className="star-clear" onClick={() => void onRate(null)}>
                  Clear
                </button>
              ) : null}
            </div>
          </div>
          {item.missing_pieces > 0 ? (
            <div><span className="muted">Missing pieces</span><span>{item.missing_pieces}</span></div>
          ) : null}
        </div>

        {/* Household (v0.8.0): who of the household has finished this —
            dates only, times stay per-member private. */}
        <CompletedBy item={item} currentUserId={user?.id} />

        <div className="form-row detail-edit-row">
          <label>
            Status
            <select
              value={item.status}
              disabled={saving}
              onChange={(e) => void changeStatus(e.target.value as ItemStatus)}
            >
              {ITEM_STATUSES.map((s) => (
                <option key={s} value={s}>{STATUS_LABELS[s]}</option>
              ))}
            </select>
          </label>
          <label>
            Stored at
            <input
              value={storage}
              onChange={(e) => setStorage(e.target.value)}
              placeholder="Shelf, bin, room…"
              disabled={saving}
              list={SUGGESTION_IDS.locations}
            />
          </label>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={saving || storage === (item.storage_location ?? "")}
            onClick={() => void onSaveStorage()}
          >
            Save location
          </button>
        </div>
        {item.status === "lent_out" ? (
          <div className="form-row">
            <label>
              Lent to
              <input
                value={borrower}
                onChange={(e) => setBorrower(e.target.value)}
                list={SUGGESTION_IDS.borrowers}
              />
            </label>
            <button type="button" className="btn btn-secondary" onClick={() => void onSaveBorrower()}>
              Save lender
            </button>
          </div>
        ) : null}
        {item.lent_out_at ? <p className="muted">Lent out since {item.lent_out_at}</p> : null}
        {statusError ? <p className="form-error" role="alert">{statusError}</p> : null}

        <label>
          Tags (comma-separated)
          <input
            defaultValue={item.tags.join(", ")}
            onBlur={(e) => void onSaveTags(e.target.value)}
            list={SUGGESTION_IDS.tags}
          />
        </label>

        {item.notes ? (
          <div>
            <span className="muted">Notes</span>
            <p>{item.notes}</p>
          </div>
        ) : null}
      </div>

      <div className="card form-stack">
        <h2>Catalog entry</h2>
        <p className="form-hint">
          {item.puzzle.verified
            ? "Verified community entry — shared by every puzzler who owns this puzzle."
            : "Unverified entry — fixes keep it unverified until another puzzler confirms them."}
        </p>
        {editingPuzzle ? (
          <PuzzleEditForm
            puzzle={item.puzzle}
            onSaved={() => {
              setEditingPuzzle(false);
              void reload(); // refresh item + re-rated completion history
            }}
          />
        ) : item.puzzle.verified && !user?.is_superuser ? (
          <p className="muted">
            Details are locked — flag the entry from the scan screen if something is wrong.
          </p>
        ) : (
          <div className="form-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setEditingPuzzle(true)}
            >
              Edit catalog details
            </button>
            {!item.puzzle.verified && user?.is_superuser ? (
              <button
                type="button"
                className="btn"
                disabled={verifying}
                onClick={() => void onVerifyEntry()}
              >
                {verifying ? "Verifying…" : "Verify catalog entry"}
              </button>
            ) : null}
          </div>
        )}
      </div>

      {/* The rest of the box (v0.23): one link per sibling, labeled by its
          member name or position. */}
      {siblings.length > 0 ? (
        <div className="card pack-siblings" data-testid="pack-siblings">
          <h2>Also in this box</h2>
          <ul>
            {siblings.map((sibling) => (
              <li key={sibling.id} className="moderation-row">
                <div>
                  <Link to={`/items/${sibling.id}`}>
                    {sibling.puzzle.pack_label ?? `Puzzle ${sibling.puzzle.pack_index}`}
                  </Link>{" "}
                  <span className="muted">
                    {sibling.puzzle.piece_count.toLocaleString()} pieces
                  </span>
                </div>
                <StatusBadge status={sibling.status} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <div className="card form-stack">
        <h2>Completions ({completions.length})</h2>
        {completions.length === 0 ? (
          <p className="muted">
            No completions logged yet.{" "}
            {completable ? "Solved it? Log a completion — the time is optional." : ""}
          </p>
        ) : (
          <ul className="completion-list">
            {completions.map((c) => {
              // The list mixes the viewer's rows with shared members' rows
              // (visible only while that member's share_stats is on).
              const mine = c.user_id === user?.id;
              return (
                <li key={c.id} className="completion-row">
                  <div>
                    {!mine && c.user_display_name ? (
                      <>
                        <span className="chip" data-testid="completion-member">
                          {c.user_display_name}
                        </span>{" "}
                      </>
                    ) : null}
                    <strong>{formatDuration(c.active_seconds)}</strong>
                    <span className="muted"> on {c.finished_at}</span>
                    <span className="muted">
                      {" "}
                      · {c.active_seconds > 0 ? `${c.pieces_per_minute} pieces/min · ` : ""}
                      {MODE_LABELS[c.mode] ?? c.mode}
                      {c.group_size > 1 ? ` · group of ${c.group_size}` : ""}
                    </span>
                  </div>
                  {mine ? (
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => void onDeleteCompletion(c.id)}
                    >
                      Delete
                    </button>
                  ) : null}
                  <CompletionPhotos completionId={c.id} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
