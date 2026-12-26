import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";

import { ApiError } from "../api/client";
import {
  formatDuration,
  getItem,
  logCompletion,
  type CollectionItemOut,
  type CompletionMode,
} from "../api/collection";
import { ReshelvePrompt } from "../components/ReshelvePrompt";
import { getReshelvePromptEnabled } from "../prefs";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Log a past completion: date + optional rough duration (hours and minutes). */
export function LogCompletionPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [title, setTitle] = useState<string | null>(null);
  const [item, setItem] = useState<CollectionItemOut | null>(null);
  const [date, setDate] = useState(today());
  const [hours, setHours] = useState("");
  const [minutes, setMinutes] = useState("");
  const [mode, setMode] = useState<CompletionMode>("casual");
  const [groupSize, setGroupSize] = useState(1);
  const [notes, setNotes] = useState("");
  const [rating, setRating] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  if (title === null && id) {
    void getItem(id)
      .then((loaded) => setTitle(loaded.puzzle.title))
      .catch(() => setTitle("unknown puzzle"));
  }

  const activeSeconds = Math.max(0, Number(hours || 0)) * 3600 + Math.max(0, Number(minutes || 0)) * 60;

  // After the completion logs, the reshelve prompt (v0.21) asks where the
  // puzzle lives now — one tap, no trip through edit. Disabled per device,
  // it bows out and the page behaves exactly as before.
  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!id) return;
    setError(null);
    setSaving(true);
    try {
      await logCompletion({
        item_id: id,
        finished_at: date,
        active_seconds: activeSeconds, // 0 = untimed
        mode,
        group_size: groupSize,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(rating ? { rating: Number(rating) } : {}),
      });
      if (getReshelvePromptEnabled()) {
        setItem(await getItem(id));
      } else {
        navigate(`/items/${id}`);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not log the completion");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <div>
          {id ? <Link to={`/items/${id}`} className="back-link">{title ?? "Puzzle"}</Link> : null}
          <h1>Log completion</h1>
        </div>
      </div>
      {item ? (
        <ReshelvePrompt item={item} onDone={() => navigate(`/items/${id}`)} />
      ) : (
      <form className="card form-stack" onSubmit={onSubmit}>
        {error ? (
          <p className="form-error" role="alert">{error}</p>
        ) : null}
        <label>
          Finished on
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </label>
        <div className="form-row">
          <label>
            Hours
            <input
              type="number"
              min={0}
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              placeholder="0"
            />
          </label>
          <label>
            Minutes
            <input
              type="number"
              min={0}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
              placeholder="0"
            />
          </label>
        </div>
        <p className="muted">
          Active time: {formatDuration(activeSeconds)}
          {activeSeconds === 0 ? " — optional: leave blank if you did not track it" : ""}
        </p>
        <div className="form-row">
          <label>
            Mode
            <select value={mode} onChange={(e) => setMode(e.target.value as CompletionMode)}>
              <option value="casual">Casual</option>
              <option value="speed">Speed</option>
              <option value="competition">Competition</option>
            </select>
          </label>
          <label>
            Group size
            <input
              type="number"
              min={1}
              max={100}
              value={groupSize}
              onChange={(e) => setGroupSize(Number(e.target.value))}
            />
          </label>
          <label>
            How much did you enjoy it?
            <select value={rating} onChange={(e) => setRating(e.target.value)}>
              <option value="">Skip</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {["Not for me", "Meh", "Fine", "Really good", "Loved it"][n - 1]}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Notes
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={() => navigate(-1)}>
            Cancel
          </button>
          <button type="submit" className="btn" disabled={saving}>
            {saving ? "Saving…" : "Log completion"}
          </button>
        </div>
      </form>
      )}
    </div>
  );
}
