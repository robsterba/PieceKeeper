import { useEffect, useState } from "react";

import { listAdminShares, revokeAdminShare, type AdminShare } from "../api/admin";

/** Admin view of every public share link (v1.1): what it exposes, whose it
 * is, and whether it still resolves. Revoking kills the public page
 * instantly; the response is the row's new truth, so a link someone else
 * already revoked just settles into its revoked state. */
export function SharesPanel() {
  const [shares, setShares] = useState<AdminShare[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listAdminShares()
      .then((rows) => {
        if (!cancelled) setShares(rows);
      })
      .catch(() => {
        if (!cancelled) {
          setError("Could not load the share links");
          setShares([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onRevoke(share: AdminShare) {
    setBusyId(share.id);
    setError(null);
    try {
      const updated = await revokeAdminShare(share.id);
      setShares(
        (current) =>
          current?.map((row) => (row.id === updated.id ? updated : row)) ?? null,
      );
    } catch {
      setError("Could not revoke the link");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="card settings-section" data-testid="shares-panel">
      <h2>Shares</h2>
      <p className="form-hint">
        Every public share link on this instance. Revoking one kills the
        public page immediately.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {shares === null && !error ? (
        <p className="empty-state">Loading…</p>
      ) : null}
      {shares?.length === 0 ? (
        <p className="muted">No share links yet.</p>
      ) : null}
      {shares?.map((share) => {
        const revoked = share.revoked_at !== null;
        return (
          <div
            key={share.id}
            className={`admin-user-row${revoked ? " admin-row-muted" : ""}`}
          >
            <div className="feedback-meta">
              <strong>{share.workspace_name}</strong>{" "}
              <span
                className={`badge badge-${share.kind === "stats" ? "unopened" : "completed"}`}
              >
                {share.kind}
              </span>{" "}
              {revoked ? (
                <span className="badge badge-error">Revoked</span>
              ) : (
                <span className="badge badge-completed">Live</span>
              )}{" "}
              <span className="muted">
                {share.owner_email ?? "deleted account"} · created{" "}
                {new Date(share.created_at).toLocaleDateString()}
              </span>
            </div>
            {revoked ? null : (
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => void onRevoke(share)}
                disabled={busyId === share.id}
              >
                {busyId === share.id ? "Revoking…" : "Revoke"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
