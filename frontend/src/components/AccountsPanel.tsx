import { useEffect, useState, type FormEvent } from "react";

import { ApiError } from "../api/client";
import {
  getAdminUser,
  listAdminUsers,
  resetAccountPassword,
  setAdminFlag,
  updateAccount,
  type AdminUser,
  type AdminUserDetail,
  type AdminUsersPage,
} from "../api/admin";
import { useAuth } from "../auth/AuthContext";

/** One page of accounts at a time — the same rhythm as the moderation
 * list, so a large membership pages instead of rendering hundreds of
 * action-bearing rows at once. */
const PAGE_SIZE = 50;

const ERROR_HINTS: Record<string, string> = {
  ADMIN_SELF_MODIFICATION: "You cannot change your own admin flag.",
  ADMIN_LAST_SUPERUSER:
    "This is the only admin — promote someone else first if you want to demote them.",
  ADMIN_SELF_DEACTIVATION: "You cannot deactivate your own account.",
  USER_NOT_FOUND: "That account no longer exists — refresh the list.",
};

/** Translate backend guard codes into plain words; anything else falls back
 * to the action's own sentence. */
function errorHint(err: unknown, fallback: string): string {
  return err instanceof ApiError && ERROR_HINTS[err.detail]
    ? ERROR_HINTS[err.detail]
    : fallback;
}

/** A failed drill-down load — the row still expands, with the reason inside. */
const DETAIL_ERROR = "error" as const;

type Detail = AdminUserDetail | typeof DETAIL_ERROR;

/** Account management (v1.1): every sign-up with search, a drill-down per
 * row (memberships, activity counts, display-name fix), and the heavy
 * actions — admin flag, deactivate/reactivate, reset password. The
 * signed-in admin's own row carries no actions (the backend refuses them
 * too); deactivated accounts read as muted and marked. */
export function AccountsPanel() {
  const { user } = useAuth();
  const [accounts, setAccounts] = useState<AdminUsersPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState<string | undefined>(
    undefined,
  );
  const [page, setPage] = useState(0);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nameEdit, setNameEdit] = useState<{ id: string; value: string } | null>(
    null,
  );
  const [resetFor, setResetFor] = useState<AdminUser | null>(null);
  const [resetPassword, setResetPassword] = useState("");
  const [resetBusy, setResetBusy] = useState(false);
  const [resetDone, setResetDone] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  // Mount, search, and paging all route through the applied query and the
  // page: either one changing refetches, and a new search restarts at the
  // first page.
  useEffect(() => {
    let cancelled = false;
    void listAdminUsers(appliedQuery, {
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
    })
      .then((results) => {
        if (!cancelled) {
          setAccounts(results);
          setError(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setError("Could not load the accounts");
          setAccounts({ items: [], total: 0 });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [appliedQuery, page]);

  /** Fold a PATCH response back into the current page (and the cached
   * drill-down). */
  function applyUpdated(updated: AdminUser) {
    setAccounts(
      (current) =>
        current
          ? {
              ...current,
              items: current.items.map((row) =>
                row.id === updated.id ? updated : row,
              ),
            }
          : null,
    );
    setDetails((current) => {
      const cached = current[updated.id];
      if (!cached || cached === DETAIL_ERROR) return current;
      return { ...current, [updated.id]: { ...cached, ...updated } };
    });
  }

  function onSearch(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setPage(0);
    setAppliedQuery(query.trim() || undefined);
  }

  async function onToggle(account: AdminUser) {
    setBusyId(account.id);
    setError(null);
    try {
      applyUpdated(await setAdminFlag(account.id, !account.is_superuser));
    } catch (err) {
      setError(errorHint(err, "Could not change the admin flag"));
    } finally {
      setBusyId(null);
    }
  }

  async function onSetActive(account: AdminUser, isActive: boolean) {
    setBusyId(account.id);
    setError(null);
    try {
      applyUpdated(await updateAccount(account.id, { is_active: isActive }));
    } catch (err) {
      setError(errorHint(err, "Could not update the account"));
    } finally {
      setBusyId(null);
    }
  }

  async function onSaveName(account: AdminUser) {
    if (!nameEdit || busyId) return;
    setBusyId(account.id);
    setError(null);
    try {
      applyUpdated(
        await updateAccount(account.id, {
          display_name: nameEdit.value.trim(),
        }),
      );
      setNameEdit(null);
    } catch (err) {
      setError(errorHint(err, "Could not save the display name"));
    } finally {
      setBusyId(null);
    }
  }

  function onToggleExpand(account: AdminUser) {
    const opening = expandedId !== account.id;
    setExpandedId(opening ? account.id : null);
    setNameEdit(null);
    if (opening && details[account.id] === undefined) {
      getAdminUser(account.id)
        .then((detail) =>
          setDetails((current) => ({ ...current, [account.id]: detail })),
        )
        .catch(() =>
          setDetails((current) => ({
            ...current,
            [account.id]: DETAIL_ERROR,
          })),
        );
    }
  }

  function openReset(account: AdminUser) {
    setResetFor(account);
    setResetPassword("");
    setResetDone(false);
    setResetError(null);
  }

  function closeReset() {
    setResetFor(null);
    setResetPassword("");
    setResetDone(false);
    setResetError(null);
  }

  async function onResetSubmit(event: FormEvent) {
    event.preventDefault();
    if (!resetFor || resetBusy) return;
    setResetBusy(true);
    setResetError(null);
    try {
      await resetAccountPassword(resetFor.id, resetPassword);
      setResetDone(true);
    } catch (err) {
      setResetError(errorHint(err, "Could not reset the password"));
    } finally {
      setResetBusy(false);
    }
  }

  return (
    <div className="card settings-section" data-testid="accounts-panel">
      <h2>Accounts</h2>
      <p className="form-hint">
        Everyone who signed up on this instance. Admins can moderate the catalog
        and see the admin area; deactivated accounts cannot log in.
      </p>

      <form className="form-row" onSubmit={onSearch}>
        <label>
          Search accounts by email
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Email substring"
          />
        </label>
        <button type="submit" className="btn btn-secondary btn-small">
          Search
        </button>
      </form>

      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}

      {accounts === null ? <p className="empty-state">Loading…</p> : null}
      {accounts?.items.length === 0 ? (
        <p className="muted">No accounts match.</p>
      ) : null}
      {accounts?.items.map((account) => {
        const self = account.id === user?.id;
        const inactive = !account.is_active;
        const expanded = expandedId === account.id;
        const detail = details[account.id];
        return (
          <div key={account.id}>
            <div
              className={`admin-user-row${inactive ? " admin-row-muted" : ""}`}
            >
              <div className="feedback-meta">
                <strong>{account.display_name ?? account.email}</strong>{" "}
                <span
                  className={`badge badge-${account.is_superuser ? "completed" : "unopened"}`}
                >
                  {account.is_superuser ? "Admin" : "User"}
                </span>{" "}
                {inactive ? (
                  <span className="badge badge-error">Deactivated</span>
                ) : null}{" "}
                <span className="muted">
                  {account.email} · joined{" "}
                  {new Date(account.created_at).toLocaleDateString()}
                </span>
              </div>
              <div className="moderation-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  aria-expanded={expanded}
                  onClick={() => onToggleExpand(account)}
                >
                  {expanded ? "Close" : "Details"}
                </button>
                {self ? null : (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => void onToggle(account)}
                      disabled={busyId === account.id}
                    >
                      {account.is_superuser ? "Revoke admin" : "Make admin"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => void onSetActive(account, !account.is_active)}
                      disabled={busyId === account.id}
                    >
                      {account.is_active ? "Deactivate" : "Reactivate"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary btn-small"
                      onClick={() => openReset(account)}
                    >
                      Reset password
                    </button>
                  </>
                )}
              </div>
            </div>
            {expanded ? (
              <div
                className="moderation-collections"
                data-testid="account-detail"
              >
                {detail === undefined ? (
                  <p className="muted">Loading…</p>
                ) : detail === DETAIL_ERROR ? (
                  <p className="form-error" role="alert">
                    Could not load the account details.
                  </p>
                ) : (
                  <>
                    <h4>Workspaces</h4>
                    {detail.memberships.length === 0 ? (
                      <p className="muted">No workspaces.</p>
                    ) : (
                      <ul>
                        {detail.memberships.map((membership) => (
                          <li key={membership.workspace_id}>
                            {membership.workspace_name} · {membership.role}{" "}
                            {membership.is_personal ? (
                              <span className="badge badge-wishlist">
                                Personal
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="muted">
                      {detail.items.toLocaleString()}{" "}
                      {detail.items === 1 ? "item" : "items"} ·{" "}
                      {detail.completions.toLocaleString()}{" "}
                      {detail.completions === 1 ? "completion" : "completions"}
                    </p>
                    {nameEdit && nameEdit.id === account.id ? (
                      <form
                        className="form-row"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void onSaveName(account);
                        }}
                      >
                        <label>
                          Display name
                          <input
                            value={nameEdit.value}
                            onChange={(event) =>
                              setNameEdit({
                                id: account.id,
                                value: event.target.value,
                              })
                            }
                          />
                        </label>
                        <button
                          type="submit"
                          className="btn btn-secondary btn-small"
                          disabled={busyId === account.id}
                        >
                          Save name
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary btn-small"
                          onClick={() => setNameEdit(null)}
                        >
                          Cancel
                        </button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-small"
                        onClick={() =>
                          setNameEdit({
                            id: account.id,
                            value: detail.display_name ?? "",
                          })
                        }
                      >
                        Fix display name
                      </button>
                    )}
                  </>
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      {accounts && accounts.total > PAGE_SIZE ? (
        <div className="pagination-row">
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={page === 0}
            onClick={() => setPage((current) => Math.max(0, current - 1))}
          >
            ‹ Prev
          </button>
          <span className="muted">
            {(page * PAGE_SIZE + 1).toLocaleString()}–
            {Math.min((page + 1) * PAGE_SIZE, accounts.total).toLocaleString()}{" "}
            of {accounts.total.toLocaleString()}
          </span>
          <button
            type="button"
            className="btn btn-secondary btn-small"
            disabled={(page + 1) * PAGE_SIZE >= accounts.total}
            onClick={() => setPage((current) => current + 1)}
          >
            Next ›
          </button>
        </div>
      ) : null}

      {resetFor ? (
        <div className="dialog-overlay" onClick={closeReset} role="presentation">
          <div
            className="card dialog-card"
            role="dialog"
            aria-modal="true"
            aria-label="Reset password"
            onClick={(event) => event.stopPropagation()}
          >
            {resetDone ? (
              <>
                <h2>Password reset</h2>
                <p>
                  The new password works, and every session belonging to{" "}
                  {resetFor.email} has been revoked — they will need to log in
                  again.
                </p>
                <div className="form-actions">
                  <button type="button" className="btn" onClick={closeReset}>
                    Done
                  </button>
                </div>
              </>
            ) : (
              <form onSubmit={onResetSubmit}>
                <h2>Reset password</h2>
                <p className="form-hint">
                  Set a new password for {resetFor.email}. Their sessions are
                  revoked immediately — they will need to log in again.
                </p>
                <label htmlFor="reset-password-input">
                  New password
                  <input
                    id="reset-password-input"
                    type="password"
                    value={resetPassword}
                    onChange={(event) => setResetPassword(event.target.value)}
                    autoComplete="new-password"
                  />
                </label>
                <p className="form-hint">At least 8 characters.</p>
                {resetError ? (
                  <p className="form-error" role="alert">
                    {resetError}
                  </p>
                ) : null}
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={closeReset}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="btn"
                    disabled={resetBusy || resetPassword.length < 8}
                  >
                    {resetBusy ? "Resetting…" : "Reset password"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
