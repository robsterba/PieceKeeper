import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../api/client";
import {
  listRecommendations,
  type RecommendationsOut,
} from "../api/recommendations";
import { PuzzleImage } from "../components/PuzzleImage";
import { StatusBadge } from "../components/StatusBadge";

/** Phase 5 (plan §12), relaunched as Discover (v0.9.0): ranked
 * what-to-build-next suggestions plus the cached LLM narrative when one is
 * configured (absent by default — the heuristics are the product; the
 * narrative is a decoration). v0.11.0: each card leads with the box image. */
export function RecommendationsPage() {
  const [data, setData] = useState<RecommendationsOut | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void listRecommendations()
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.detail : "Could not load suggestions"));
  }, []);

  if (error) return <div className="page"><p className="form-error" role="alert">{error}</p></div>;
  if (!data) return <div className="page"><p className="empty-state">Loading…</p></div>;

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <h1>Discover</h1>
        <div className="page-actions">
          <Link to="/" className="btn btn-secondary">Collection</Link>
        </div>
      </div>

      {data.narrative ? (
        <div className="card narrative-card">
          <p className="narrative-text">{data.narrative.text}</p>
          <p className="muted narrative-model">{data.narrative.model}</p>
        </div>
      ) : null}

      {data.items.length === 0 ? (
        <p className="empty-state">
          Nothing to suggest yet — add a puzzle to your wishlist or leave one unopened.
        </p>
      ) : (
        <ul className="recommendation-list">
          {data.items.map((rec) => (
            <li key={rec.item_id} className="card recommendation-card">
              <div className="recommendation-media">
                <PuzzleImage puzzle={rec.puzzle} />
              </div>
              <div className="recommendation-body">
                <div className="recommendation-head">
                  <Link to={`/items/${rec.item_id}`} className="recommendation-title">
                    {rec.puzzle.title}
                  </Link>
                  <StatusBadge status={rec.status} />
                  {rec.sponsored ? <span className="chip">Sponsored</span> : null}
                </div>
                <p className="item-card-meta">
                  {rec.puzzle.brand} · {rec.puzzle.piece_count.toLocaleString()} pieces
                </p>
                <p className="recommendation-reason">{rec.reason}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
