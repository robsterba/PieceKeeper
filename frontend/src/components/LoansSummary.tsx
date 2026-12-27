import { useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../api/client";
import {
  loanDurationOut,
  updateItem,
  type CollectionItemOut,
} from "../api/collection";
import { ReshelvePrompt } from "./ReshelvePrompt";
import { getReshelvePromptEnabled } from "../prefs";

/** Loans summary (v0.5.0): lent-out puzzles with who has them and for how
 * long, so aging loans stay visible instead of hiding behind a status
 * filter. Rendered only when there is at least one loan out.
 *
 * v0.22: a return is one tap. "Mark returned" clears the loan, lands the
 * status where reality puts it (completed if it was ever finished,
 * unopened otherwise), and the reshelve prompt asks where it goes back —
 * the mirror of the completion-time prompt. */
export function LoansSummary({
  items,
  onChanged,
}: {
  items: CollectionItemOut[];
  onChanged?: () => void;
}) {
  const [returned, setReturned] = useState<CollectionItemOut | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function markReturned(item: CollectionItemOut) {
    setBusyId(item.id);
    setError(null);
    try {
      const updated = await updateItem(item.id, {
        status: item.completions_count > 0 ? "completed" : "unopened",
      });
      if (getReshelvePromptEnabled()) setReturned(updated);
      onChanged?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not mark the loan returned");
    } finally {
      setBusyId(null);
    }
  }

  if (items.length === 0 && !returned) return null;
  return (
    <div className="card form-stack" data-testid="loans-summary">
      <h2>Out on loan ({items.length})</h2>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      <ul className="moderation-list">
        {items.map((item) => (
          <li key={item.id} className="moderation-row">
            <div>
              <Link to={`/items/${item.id}`}>{item.puzzle.title}</Link>{" "}
              <span className="muted">
                — lent to {item.borrower}
                {item.lent_out_at ? ` — ${loanDurationOut(item.lent_out_at)}` : ""}
              </span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-small"
              disabled={busyId !== null}
              data-testid={`return-${item.id}`}
              onClick={() => void markReturned(item)}
            >
              Mark returned
            </button>
          </li>
        ))}
      </ul>
      {returned ? (
        <ReshelvePrompt
          item={returned}
          onDone={() => {
            setReturned(null);
            onChanged?.();
          }}
        />
      ) : null}
    </div>
  );
}
