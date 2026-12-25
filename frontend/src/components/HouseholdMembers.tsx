import { useCallback, useEffect, useState } from "react";

import { ApiError } from "../api/client";
import {
  createWorkspaceInvite,
  listMembers,
  updateMyMembership,
  type MemberOut,
} from "../api/workspaces";
import { MemberDot } from "./CompletedBy";

/** One household's management card: who is in it, the invite link, and the
 * share-stats toggle. Only the caller's own row is interactive — sharing is
 * always self-service, never toggled for someone else. */
export function HouseholdMembers({
  workspaceId,
  currentUserId,
}: {
  workspaceId: string;
  currentUserId: string;
}) {
  const [members, setMembers] = useState<MemberOut[] | null>(null);
  const [inviteUrl, setInviteUrl] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      setMembers(await listMembers(workspaceId));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not load members");
    }
  }, [workspaceId]);

  useEffect(() => {
    setMembers(null);
    setInviteUrl(null);
    setNotice(null);
    void reload();
  }, [reload]);

  async function onInvite() {
    setBusy(true);
    setError(null);
    try {
      const invite = await createWorkspaceInvite(workspaceId);
      setInviteUrl(`${window.location.origin}/invite/${invite.token}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not create the invite");
    } finally {
      setBusy(false);
    }
  }

  async function onToggleShare(shareStats: boolean) {
    setBusy(true);
    setError(null);
    // Optimistic: the checkbox reflects the choice immediately instead of
    // snapping back while the request is in flight; reload() reconciles.
    setMembers(
      (current) =>
        current?.map((m) =>
          m.user_id === currentUserId ? { ...m, share_stats: shareStats } : m,
        ) ?? current,
    );
    let failure: string | null = null;
    try {
      const updated = await updateMyMembership(workspaceId, shareStats);
      setNotice(
        updated.share_stats
          ? "Your times and stats are now visible to this household's members."
          : "Your times and stats are private again.",
      );
    } catch (err) {
      failure = err instanceof ApiError ? err.detail : "Could not update sharing";
    }
    await reload(); // reconcile with the server either way
    if (failure) setError(failure);
    setBusy(false);
  }

  if (error && !members) {
    return (
      <p className="form-error" role="alert">
        {error}
      </p>
    );
  }
  if (!members) return <p className="muted">Loading members…</p>;

  return (
    <>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="banner banner-ok" role="status">
          {notice}
        </p>
      ) : null}

      <ul className="member-list" data-testid="household-members">
        {members.map((member) => {
          const isMe = member.user_id === currentUserId;
          return (
            <li key={member.user_id} className="member-row">
              <div>
                <strong>
                  <MemberDot color={member.color} />
                  {isMe ? `${member.display_name} (you)` : member.display_name}
                </strong>
                <span className="muted"> {member.email}</span>
              </div>
              <div className="member-row-actions">
                <span className="chip">{member.role}</span>
                {isMe ? (
                  <label className="choice-row" data-testid="share-stats-me">
                    <input
                      type="checkbox"
                      checked={member.share_stats}
                      disabled={busy}
                      onChange={(e) => void onToggleShare(e.target.checked)}
                    />
                    Shares my stats
                  </label>
                ) : member.share_stats ? (
                  <span className="chip">Shares stats</span>
                ) : (
                  <span className="chip">Private</span>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="form-actions">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void onInvite()}
          disabled={busy}
        >
          Create invite link
        </button>
        {inviteUrl ? (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void navigator.clipboard?.writeText(inviteUrl)}
            data-testid="copy-invite"
          >
            Copy link
          </button>
        ) : null}
      </div>
      {inviteUrl ? (
        <p role="status" data-testid="invite-link" className="invite-link">
          {inviteUrl}
          <span className="form-hint">
            {" "}
            Single use — share it with your household; they choose to register or log in.
          </span>
        </p>
      ) : null}
    </>
  );
}
