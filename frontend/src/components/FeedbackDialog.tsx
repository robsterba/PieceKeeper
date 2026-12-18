import { useState, type FormEvent } from "react";

import { ApiError } from "../api/client";
import { submitFeedback, type FeedbackKind } from "../api/feedback";
import { MessageIcon } from "./icons";

const KIND_LABELS: Record<FeedbackKind, string> = {
  bug: "Something is broken",
  idea: "I have an idea",
  question: "I have a question",
};

/** The header feedback box (v0.9.x): one tap from anywhere to send a bug,
 * an idea, or a question. Submissions stay on the instance — superusers
 * review them in Settings. */
export function FeedbackDialog() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>("idea");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setOpen(false);
    setSent(false);
    setMessage("");
    setError(null);
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      await submitFeedback({ kind, message: text });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not send feedback");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn-secondary btn nav-link"
        aria-label="Feedback"
        onClick={() => setOpen(true)}
      >
        <MessageIcon />
        <span className="nav-text">Feedback</span>
      </button>
      {open ? (
        <div
          className="dialog-overlay"
          onClick={close}
          role="presentation"
        >
          <div
            className="card dialog-card"
            role="dialog"
            aria-modal="true"
            aria-label="Send feedback"
            onClick={(event) => event.stopPropagation()}
          >
            {sent ? (
              <>
                <h2>Thank you!</h2>
                <p>
                  Your feedback landed with the instance owner — it helps shape
                  what PieceKeeper becomes next.
                </p>
                <div className="form-actions">
                  <button type="button" className="btn" onClick={close}>
                    Done
                  </button>
                </div>
              </>
            ) : (
              <form onSubmit={onSubmit}>
                <h2>Send feedback</h2>
                <select
                  aria-label="What is this about?"
                  value={kind}
                  onChange={(event) => setKind(event.target.value as FeedbackKind)}
                >
                  {(Object.keys(KIND_LABELS) as FeedbackKind[]).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABELS[k]}
                    </option>
                  ))}
                </select>
                <textarea
                  aria-label="Tell us more"
                  rows={5}
                  maxLength={2000}
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder="A rough edge, a wish, a question — anything helps."
                  required
                />
                {error ? (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                ) : null}
                <div className="form-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={close}
                  >
                    Cancel
                  </button>
                  <button type="submit" className="btn" disabled={busy || !message.trim()}>
                    {busy ? "Sending…" : "Send"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
