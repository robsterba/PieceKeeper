import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { ApiError } from "../api/client";
import { formatDuration, getItem, listItems, type CollectionItemOut } from "../api/collection";
import {
  discardTimer,
  formatClock,
  groupLabel,
  pauseTimer,
  resumeTimer,
  startTimer,
  stopTimer,
  type TimerStop,
} from "../api/timers";
import { useActiveTimer } from "../timers/useActiveTimer";
import { ReshelvePrompt } from "../components/ReshelvePrompt";
import { getReshelvePromptEnabled } from "../prefs";

interface FinishedSolve {
  title: string;
  activeSeconds: number;
  piecesPerMinute: number;
  groupSize: number;
}

export function TimerPage() {
  const { timer, displaySeconds, loaded, error, apply, refresh } = useActiveTimer();
  const [candidates, setCandidates] = useState<CollectionItemOut[]>([]);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [sessionMode, setSessionMode] = useState<TimerStop["mode"]>("speed");
  const [groupSize, setGroupSize] = useState(1);
  const [notes, setNotes] = useState("");
  const [finished, setFinished] = useState<FinishedSolve | null>(null);
  // The item behind the just-finished solve, for the reshelve prompt (v0.21).
  const [reshelveItem, setReshelveItem] = useState<CollectionItemOut | null>(null);

  // Keep the screen awake while a solve runs (plan §7 Wake Lock). The timer
  // is server-authoritative, so a missing or released lock is cosmetic.
  const running = timer?.status === "running";
  useEffect(() => {
    if (!running) return;
    type Sentinel = { release: () => Promise<void> };
    const nav = navigator as Navigator & {
      wakeLock?: { request: (type: "screen") => Promise<Sentinel> };
    };
    let sentinel: Sentinel | null = null;
    const acquire = async () => {
      try {
        if (nav.wakeLock && document.visibilityState === "visible") {
          sentinel = await nav.wakeLock.request("screen");
        }
      } catch {
        /* unsupported or denied: the solve still times correctly */
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void acquire();
    };
    void acquire();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      void sentinel?.release().catch(() => undefined);
    };
  }, [running]);

  const loadCandidates = useCallback(async () => {
    try {
      // In-progress first (already open at the table), then unopened boxes.
      const [inProgress, unopened] = await Promise.all([
        listItems({ status: "in_progress", limit: 100 }),
        listItems({ status: "unopened", limit: 100 }),
      ]);
      setCandidates([...inProgress.items, ...unopened.items]);
      setPickerError(null);
    } catch (err) {
      setPickerError(err instanceof ApiError ? err.detail : "Could not load puzzles");
    }
  }, []);

  useEffect(() => {
    if (loaded && !timer && !finished) void loadCandidates();
  }, [loaded, timer, finished, loadCandidates]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setActionError(null);
    try {
      await action();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.detail : "Something went wrong");
      // 409 usually means another tab changed the timer first: re-sync.
      if (err instanceof ApiError && err.status === 409) void refresh();
    } finally {
      setBusy(false);
    }
  }

  const onStart = (itemId: string) =>
    run(async () => {
      apply(await startTimer(itemId));
      setFinished(null);
    });

  const onPause = () => run(async () => apply(await pauseTimer(timer!.id)));
  const onResume = () => run(async () => apply(await resumeTimer(timer!.id)));

  const onDiscard = () =>
    run(async () => {
      await discardTimer(timer!.id);
      apply(null);
      setFinishing(false);
    });

  const onStop = () =>
    run(async () => {
      const current = timer!;
      const result = await stopTimer(current.id, {
        mode: sessionMode,
        group_size: groupSize,
        notes: notes.trim() || undefined,
      });
      apply(null);
      setFinishing(false);
      setNotes("");
      setGroupSize(1);
      setSessionMode("speed");
      setFinished({
        title: current.item_title,
        activeSeconds: result.completion.active_seconds,
        piecesPerMinute: result.completion.pieces_per_minute,
        groupSize: result.completion.group_size,
      });
      // Where does it live now? Only when the prompt is enabled — otherwise
      // the done card stays exactly as it was.
      setReshelveItem(null);
      if (getReshelvePromptEnabled()) {
        try {
          setReshelveItem(await getItem(current.item_id));
        } catch {
          /* the solve is logged; the shelf question can fail independently */
        }
      }
    });

  if (error) {
    return (
      <div className="page">
        <p className="form-error" role="alert">{error}</p>
      </div>
    );
  }
  if (!loaded) return <div className="page"><p className="empty-state">Loading…</p></div>;

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <h1>Timer</h1>
        <div className="page-actions">
          <Link to="/speed" className="btn btn-secondary">Speed</Link>
        </div>
      </div>

      <p className="muted timer-hint">
        The clock runs on the server: lock your phone, switch apps, come back
        tomorrow — pause and the time waits with you.
      </p>

      {finished ? (
        <div className="card timer-done" data-testid="timer-done">
          <h2>Solve logged</h2>
          <p className="timer-done-line">
            <strong>{finished.title}</strong> — {formatDuration(finished.activeSeconds)} active
            time · {finished.piecesPerMinute} pieces/min · {groupLabel(finished.groupSize)}
          </p>
          {reshelveItem ? (
            <ReshelvePrompt item={reshelveItem} onDone={() => setReshelveItem(null)} />
          ) : null}
          <div className="timer-done-actions">
            <Link to="/speed" className="btn">Speed dashboard</Link>
            <button type="button" className="btn btn-secondary" onClick={() => setFinished(null)}>
              Time another
            </button>
          </div>
        </div>
      ) : timer ? (
        <div className="card timer-card" data-testid="timer-active">
          <p className="timer-item">
            {timer.item_title}
            <span className="muted"> · {timer.piece_count.toLocaleString()} pieces</span>
          </p>
          <p className="timer-clock" data-testid="timer-clock">
            {formatClock(displaySeconds)}
          </p>
          {timer.status === "paused" ? (
            <p className="timer-paused-note" data-testid="timer-paused">Paused</p>
          ) : null}
          <div className="timer-actions">
            {timer.status === "running" ? (
              <button
                type="button"
                className="btn btn-timer"
                disabled={busy}
                onClick={() => void onPause()}
              >
                Pause
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-timer"
                disabled={busy}
                onClick={() => void onResume()}
              >
                Resume
              </button>
            )}
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => setFinishing((f) => !f)}
            >
              Finish
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => void onDiscard()}
            >
              Discard
            </button>
          </div>
          {finishing ? (
            <form
              className="timer-finish-form"
              onSubmit={(event) => {
                event.preventDefault();
                void onStop();
              }}
            >
              <label>
                Session type
                <select
                  value={sessionMode}
                  onChange={(event) => setSessionMode(event.target.value as TimerStop["mode"])}
                >
                  <option value="speed">Speed run</option>
                  <option value="competition">Competition</option>
                </select>
              </label>
              <label>
                Who solved it?
                <select
                  value={groupSize}
                  onChange={(event) => setGroupSize(Number(event.target.value))}
                >
                  <option value={1}>Solo</option>
                  <option value={2}>Pair</option>
                  <option value={3}>Team (3+)</option>
                </select>
              </label>
              <label>
                Notes (optional)
                <input
                  value={notes}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Edge pieces first, as always…"
                />
              </label>
              <button type="submit" className="btn btn-timer" disabled={busy}>
                Stop &amp; log solve
              </button>
            </form>
          ) : null}
          {actionError ? <p className="form-error" role="alert">{actionError}</p> : null}
        </div>
      ) : (
        <div>
          {pickerError ? <p className="form-error" role="alert">{pickerError}</p> : null}
          {candidates.length === 0 ? (
            <div className="empty-state">
              <p>No puzzles ready to time. Add one, or move one to in progress.</p>
              <Link to="/items/new" className="btn">Add puzzle</Link>
            </div>
          ) : (
            <ul className="timer-pick-list" data-testid="timer-pick-list">
              {candidates.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    className="btn btn-secondary timer-pick"
                    disabled={busy}
                    onClick={() => void onStart(item.id)}
                  >
                    <strong>{item.puzzle.title}</strong>
                    <span className="muted">
                      {item.puzzle.brand} · {item.puzzle.piece_count.toLocaleString()} pieces
                      {item.status === "in_progress" ? " · in progress" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
