import { useEffect, useState } from "react";

import { ApiError } from "../api/client";
import { listAdminUsers, setAdminFlag, type AdminUser } from "../api/admin";
import { FeedbackReview } from "../components/FeedbackReview";
import { IntegrationsPanel } from "../components/IntegrationsPanel";
import { ModerationPanel } from "../components/ModerationPanel";
import { useAuth } from "../auth/AuthContext";

const ERROR_HINTS: Record<string, string> = {
  ADMIN_SELF_MODIFICATION: "You cannot change your own admin flag.",
  ADMIN_LAST_SUPERUSER:
    "This is the only admin — promote someone else first if you want to demote them.",
};

/** Account management: every sign-up with its admin flag, one tap to flip.
 * The signed-in admin's own row has no toggle (the backend refuses it too). */
function AccountsSection() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listAdminUsers()
      .then((list) => {
        if (!cancelled) setAccounts(list);
      })
      .catch(() => {
        if (!cancelled) setAccounts([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onToggle(account: AdminUser) {
    setError(null);
    try {
      const updated = await setAdminFlag(account.id, !account.is_superuser);
      setAccounts(
        (current) =>
          current?.map((row) => (row.id === updated.id ? updated : row)) ?? null,
      );
    } catch (err) {
      setError(
        err instanceof ApiError
          ? (ERROR_HINTS[err.detail] ?? "Could not change the admin flag")
          : "Could not change the admin flag",
      );
    }
  }

  return (
    <div className="card settings-section">
      <h2>Accounts</h2>
      <p className="form-hint">
        Everyone who signed up on this instance. Admins can moderate the catalog
        and see the admin area.
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {accounts === null ? <p className="empty-state">Loading…</p> : null}
      {accounts?.map((account) => {
        const self = account.id === user?.id;
        return (
          <div key={account.id} className="admin-user-row">
            <div className="feedback-meta">
              <strong>{account.display_name ?? account.email}</strong>{" "}
              <span className={`badge badge-${account.is_superuser ? "completed" : "unopened"}`}>
                {account.is_superuser ? "Admin" : "User"}
              </span>{" "}
              <span className="muted">
                {account.email} · joined{" "}
                {new Date(account.created_at).toLocaleDateString()}
              </span>
            </div>
            {self ? null : (
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => void onToggle(account)}
              >
                {account.is_superuser ? "Revoke admin" : "Make admin"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** The admin area: integrations, accounts, catalog moderation, and feedback
 * review — all superuser-only (the nav link and the route guard enforce it
 * too). v0.11.0: compact working density (see .admin-page in the theme). */
export function AdminPage() {
  return (
    <div className="admin-page">
      <div className="card settings-section">
        <h1>Admin</h1>
        <p className="form-hint">
          Instance-wide tools: integrations, accounts, catalog moderation, and
          feedback.
        </p>
      </div>
      <IntegrationsPanel />
      <AccountsSection />
      <ModerationPanel />
      <FeedbackReview />
    </div>
  );
}
