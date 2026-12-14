import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../api/client";
import { fetchStatsSummary, type StatsSummaryOut } from "../api/collection";
import { MemberPicker } from "../components/MemberPicker";
import { SharePanel } from "../components/SharePanel";

function formatHours(totalSeconds: number): string {
  const hours = totalSeconds / 3600;
  if (hours === 0) return "0h";
  if (hours < 10) return `${hours.toFixed(1)}h`;
  return `${Math.round(hours)}h`;
}

export function StatsPage() {
  const [summary, setSummary] = useState<StatsSummaryOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  // Household (v0.8.0): null = own stats; a member's id = their shared view.
  const [memberId, setMemberId] = useState<string | null>(null);

  useEffect(() => {
    setSummary(null);
    void fetchStatsSummary(memberId ?? undefined)
      .then(setSummary)
      .catch((err) => setError(err instanceof ApiError ? err.detail : "Could not load stats"));
  }, [memberId]);

  if (error) return <div className="page"><p className="form-error" role="alert">{error}</p></div>;
  if (!summary) return <div className="page"><p className="empty-state">Loading…</p></div>;

  const maxBucketPieces = Math.max(1, ...summary.by_bucket.map((b) => b.total_pieces));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Stats</h1>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={sharing}
            onClick={() => setSharing((open) => !open)}
          >
            Share
          </button>
          <Link to="/" className="btn btn-secondary">Collection</Link>
        </div>
      </div>

      {sharing ? <SharePanel kind="stats" /> : null}

      <MemberPicker selected={memberId} onSelect={setMemberId} />

      <div className="stats-cards">
        <div className="card stat-card">
          <span className="stat-value">{summary.completions}</span>
          <span className="stat-label">puzzles completed</span>
        </div>
        <div className="card stat-card">
          <span className="stat-value">{formatHours(summary.total_active_seconds)}</span>
          <span className="stat-label">active solving time</span>
        </div>
        <div className="card stat-card">
          <span className="stat-value">{summary.total_pieces.toLocaleString()}</span>
          <span className="stat-label">pieces assembled</span>
        </div>
        <div className="card stat-card">
          <span className="stat-value">{summary.pieces_per_minute.toFixed(1)}</span>
          <span className="stat-label">pieces per minute</span>
        </div>
        <div className="card stat-card">
          <span className="stat-value">
            {summary.avg_rating != null ? `${summary.avg_rating.toFixed(1)}★` : "—"}
          </span>
          <span className="stat-label">average rating</span>
        </div>
      </div>

      <div className="card">
        <h2>By piece count</h2>
        {summary.completions === 0 ? (
          <p className="muted">Log completions to see your speed by puzzle size.</p>
        ) : (
          <table className="stats-table">
            <thead>
              <tr>
                <th>Pieces</th>
                <th>Solved</th>
                <th>Total time</th>
                <th>Pieces/min</th>
                <th aria-label="Share of pieces assembled" />
              </tr>
            </thead>
            <tbody>
              {summary.by_bucket.map((bucket) => (
                <tr key={bucket.label}>
                  <td>{bucket.label}</td>
                  <td>{bucket.completions}</td>
                  <td>{formatHours(bucket.total_active_seconds)}</td>
                  <td>{bucket.pieces_per_minute.toFixed(1)}</td>
                  <td className="bar-cell">
                    <span
                      className="bar"
                      style={{ width: `${Math.round((bucket.total_pieces / maxBucketPieces) * 100)}%` }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
