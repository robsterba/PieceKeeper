import { useEffect, useState } from "react";

import {
  getAdminOverview,
  type AdminOverview,
  type OverviewTopPuzzle,
} from "../api/admin";

function StatCard({
  label,
  value,
  hint,
  testId,
}: {
  label: string;
  value: number;
  hint?: string;
  testId: string;
}) {
  return (
    <div className="card stat-card" data-testid={testId}>
      <span className="stat-value">{value.toLocaleString()}</span>
      <span className="stat-label">{label}</span>
      {hint ? <span className="stat-label muted">{hint}</span> : null}
    </div>
  );
}

/** One of the overview top-10 lists: "brand — title (N pieces)" with the
 * count on the right. Empty lists say so instead of ten blank rows. */
function TopList({
  title,
  rows,
  emptyLabel,
}: {
  title: string;
  rows: OverviewTopPuzzle[];
  emptyLabel: string;
}) {
  return (
    <>
      <h3>{title}</h3>
      {rows.length === 0 ? (
        <p className="muted">{emptyLabel}</p>
      ) : (
        <ul className="moderation-list">
          {rows.map((row) => (
            <li key={row.puzzle_id} className="moderation-row">
              <div className="moderation-entry">
                <strong>{row.brand}</strong> — {row.title} (
                {row.piece_count.toLocaleString()} pieces)
              </div>
              <span className="muted">{row.count.toLocaleString()}</span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The admin overview (v1.1): instance-wide counts — puzzles, flags,
 * accounts, workspaces, items, completions, live shares — each with its
 * split where one matters, plus the most-completed and most-owned top 10s.
 * Counts only: the privacy line is how the instance is doing, never who. */
export function OverviewPanel() {
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAdminOverview()
      .then((data) => {
        if (!cancelled) setOverview(data);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load the overview");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="card settings-section" data-testid="overview-panel">
      <h2>Overview</h2>
      <p className="form-hint">
        How this instance is doing — counts only, never who is doing what.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {overview === null && !error ? (
        <p className="empty-state">Loading…</p>
      ) : null}
      {overview ? (
        <>
          <div className="stats-cards">
            <StatCard
              testId="stat-puzzles"
              label="Puzzles"
              value={overview.puzzles}
              hint={`${overview.puzzles_verified.toLocaleString()} verified · ${overview.puzzles_unverified.toLocaleString()} unverified`}
            />
            <StatCard
              testId="stat-open-flags"
              label="Open flags"
              value={overview.open_flags}
            />
            <StatCard
              testId="stat-accounts"
              label="Accounts"
              value={overview.accounts}
              hint={`${overview.accounts_active.toLocaleString()} active · ${(overview.accounts - overview.accounts_active).toLocaleString()} deactivated`}
            />
            <StatCard
              testId="stat-workspaces"
              label="Workspaces"
              value={overview.workspaces}
            />
            <StatCard
              testId="stat-items"
              label="Items"
              value={overview.items}
            />
            <StatCard
              testId="stat-completions"
              label="Completions"
              value={overview.completions}
              hint={`${overview.completions_last_30_days.toLocaleString()} in the last 30 days`}
            />
            <StatCard
              testId="stat-shares"
              label="Active shares"
              value={overview.active_shares}
            />
          </div>
          <TopList
            title="Most completed"
            rows={overview.top_completed}
            emptyLabel="No completions yet."
          />
          <TopList
            title="Most owned"
            rows={overview.top_owned}
            emptyLabel="No owned puzzles yet."
          />
        </>
      ) : null}
    </div>
  );
}
