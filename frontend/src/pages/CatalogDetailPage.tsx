import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { useAuth } from "../auth/AuthContext";
import { ApiError } from "../api/client";
import {
  confirmPuzzle,
  fetchPuzzleStats,
  getPackByBarcode,
  getPuzzle,
  listPuzzleCollections,
  type PuzzleCollectionOut,
  type PuzzleOut,
  type PuzzleStatsOut,
} from "../api/catalog";
import { PuzzleImage } from "../components/PuzzleImage";
import { packChipLabel } from "./CatalogPage";

/** The stats line in human copy (v1.1): app-wide counts only, e.g.
 * "Held by 2 collections · 3 completions by 2 members". Who and how fast
 * stays private — this is the shared catalog, not a leaderboard. */
export function formatPuzzleStats(stats: PuzzleStatsOut): string {
  const collections = `${stats.collections.toLocaleString()} collection${stats.collections === 1 ? "" : "s"}`;
  const completions = `${stats.completions.toLocaleString()} completion${stats.completions === 1 ? "" : "s"}`;
  const solvers = `${stats.solvers.toLocaleString()} member${stats.solvers === 1 ? "" : "s"}`;
  return `Held by ${collections} · ${completions} by ${solvers}`;
}

/** v1.1 community catalog browse detail: one shared entry's facts, its
 * app-wide usage stats, and — for superusers only — the collections that
 * reference it plus one-tap verification and the admin edit shortcut.
 * Regular members get the catalog's public face: no workspace names, no
 * moderation tools. */
export function CatalogDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [puzzle, setPuzzle] = useState<PuzzleOut | null>(null);
  const [stats, setStats] = useState<PuzzleStatsOut | null>(null);
  const [members, setMembers] = useState<PuzzleOut[]>([]);
  const [collections, setCollections] = useState<PuzzleCollectionOut[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const reload = useCallback(async () => {
    if (!id) return;
    setError(null);
    try {
      const [entry, usage] = await Promise.all([
        getPuzzle(id),
        fetchPuzzleStats(id),
      ]);
      setPuzzle(entry);
      setStats(usage);
      // Pack members (v0.23): the sibling catalog rows sharing this box —
      // fetched only when the entry itself carries pack fields.
      if (entry.barcode && entry.pack_index != null) {
        getPackByBarcode(entry.barcode)
          .then((rows) => setMembers(rows.filter((row) => row.id !== entry.id)))
          .catch(() => setMembers([]));
      } else {
        setMembers([]);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not load the entry");
    }
  }, [id]);

  useEffect(() => {
    void reload();
  }, [reload]);

  // Superuser-only usage list: workspace names are other users' data, so
  // the fetch never fires for regular members.
  useEffect(() => {
    if (!user?.is_superuser || !id) return;
    let cancelled = false;
    listPuzzleCollections(id)
      .then((rows) => {
        if (!cancelled) setCollections(rows);
      })
      .catch(() => {
        if (!cancelled) setCollections([]);
      });
    return () => {
      cancelled = true;
    };
  }, [user?.is_superuser, id]);

  // One-tap verify (superuser): the admin's word counts. The badge flips in
  // place from the returned entry.
  async function onVerify() {
    if (!puzzle) return;
    setVerifying(true);
    setActionError(null);
    try {
      setPuzzle(await confirmPuzzle(puzzle.id));
    } catch (err) {
      setActionError(err instanceof ApiError ? err.detail : "Could not verify the entry");
    } finally {
      setVerifying(false);
    }
  }

  if (error && !puzzle) {
    return (
      <div className="page">
        <p className="form-error" role="alert">{error}</p>
        <Link to="/catalog" className="btn btn-secondary">Back to catalog</Link>
      </div>
    );
  }
  if (!puzzle) return <div className="page"><p className="empty-state">Loading…</p></div>;

  const isSuperuser = !!user?.is_superuser;

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          <Link to="/catalog" className="back-link">Catalog</Link>
          <h1>{puzzle.title}</h1>
          <span className="chip" data-testid="verified-badge">
            {puzzle.verified ? "Verified" : "Unverified"}
          </span>
          {packChipLabel(puzzle) ? (
            <span className="chip">{packChipLabel(puzzle)}</span>
          ) : null}
        </div>
        {/* Admin affordances (v1.1): superusers only — a regular member
            never sees moderation tools on the shared catalog. */}
        <div className="page-actions">
          {isSuperuser && !puzzle.verified ? (
            <button
              type="button"
              className="btn"
              disabled={verifying}
              onClick={() => void onVerify()}
            >
              {verifying ? "Verifying…" : "Verify"}
            </button>
          ) : null}
          {isSuperuser ? (
            <Link to="/admin?tab=catalog" className="btn btn-secondary">
              Edit in admin
            </Link>
          ) : null}
        </div>
      </div>

      {actionError ? (
        <p className="form-error" role="alert">{actionError}</p>
      ) : null}

      <div className="card form-stack">
        <PuzzleImage puzzle={puzzle} />
        <div className="detail-grid">
          <div><span className="muted">Brand</span><span>{puzzle.brand}</span></div>
          <div>
            <span className="muted">Pieces</span>
            <span>{puzzle.piece_count.toLocaleString()}</span>
          </div>
          {puzzle.artist ? (
            <div><span className="muted">Artist</span><span>{puzzle.artist}</span></div>
          ) : null}
          {puzzle.dimensions ? (
            <div>
              <span className="muted">Finished size</span>
              <span>{puzzle.dimensions}</span>
            </div>
          ) : null}
          {puzzle.barcode ? (
            <div><span className="muted">Barcode</span><span>{puzzle.barcode}</span></div>
          ) : null}
        </div>
        <p className="item-card-meta" data-testid="stats-line">
          {stats ? formatPuzzleStats(stats) : "Loading…"}
        </p>
        <p className="form-hint">
          {puzzle.verified
            ? "A verified community entry — confirmed by a puzzler with the box in hand."
            : "An unverified entry — contributed by a member and waiting for a confirming scan."}
        </p>
      </div>

      {/* The rest of the box (v0.23): the sibling catalog entries sharing
          this multi-puzzle box, in box order. */}
      {members.length > 0 ? (
        <div className="card pack-siblings" data-testid="pack-members">
          <h2>Also in this box</h2>
          <ul>
            {members.map((member) => (
              <li key={member.id} className="moderation-row">
                <div>
                  <Link to={`/catalog/${member.id}`}>
                    {member.pack_label ?? `Puzzle ${member.pack_index}`}
                  </Link>{" "}
                  <span className="muted">
                    {member.piece_count.toLocaleString()} pieces
                  </span>
                </div>
                <span className="chip">
                  {member.verified ? "Verified" : "Unverified"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Superuser-only blast radius (v0.11.0 catalog management): every
          collection that references the entry — the reach of an edit. */}
      {isSuperuser && collections !== null ? (
        <div className="card" data-testid="entry-collections">
          <h2>In collections</h2>
          {collections.length === 0 ? (
            <p className="muted">No collection holds this puzzle yet.</p>
          ) : (
            <ul className="moderation-list">
              {collections.map((row) => (
                <li key={row.workspace_id} className="moderation-row">
                  <div>{row.workspace_name}</div>
                  <span className="muted">
                    {row.item_count} {row.item_count === 1 ? "item" : "items"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
