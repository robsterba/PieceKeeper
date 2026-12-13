import { useEffect, useMemo, useState } from "react";

import { ApiError } from "../api/client";
import { formatDuration, MODE_LABELS } from "../api/collection";
import {
  deleteMspToken,
  getMspStatus,
  importMspResults,
  previewMspResults,
  saveMspToken,
  type MspImportMode,
  type MspPreview,
  type MspResultRow,
  type MspStatus,
} from "../api/msp";
import { listWorkspaces, type WorkspaceOut } from "../api/workspaces";

function rowLabel(row: MspResultRow): string | null {
  if (row.already_imported) return "Already imported";
  if (!row.importable) return row.reason ?? "Not importable";
  if (row.in_collection) return "In your collection";
  return null;
}

function importSelected(
  rows: MspResultRow[],
  selected: ReadonlySet<string>,
): string[] {
  return rows
    .filter((row) => selected.has(row.time_id))
    .filter((row) => row.importable && !row.already_imported)
    .map((row) => row.time_id);
}

/**
 * MySpeedPuzzling import (v0.15): link a personal access token, preview the
 * account's results, and bring them in as completions. Timed results take
 * the tag chosen here (speed by default — MySpeedPuzzling does not say which
 * solves were competitions); untimed ones always land as casual.
 */
export function MspPanel() {
  const [status, setStatus] = useState<MspStatus | null>(null);
  const [workspaces, setWorkspaces] = useState<WorkspaceOut[]>([]);
  const [workspaceId, setWorkspaceId] = useState<string>("");
  const [mode, setMode] = useState<MspImportMode>("speed");
  const [token, setToken] = useState("");
  const [preview, setPreview] = useState<MspPreview | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getMspStatus()
      .then(setStatus)
      .catch((err) => setError(err instanceof ApiError ? err.detail : "Could not load the link"));
    listWorkspaces()
      .then((all) => {
        setWorkspaces(all);
        const personal = all.find((workspace) => workspace.is_personal);
        setWorkspaceId(personal?.id ?? all[0]?.id ?? "");
      })
      .catch(() => undefined);
  }, []);

  const selectableRows = useMemo(
    () =>
      (preview?.rows ?? []).filter(
        (row) => row.importable && !row.already_imported,
      ),
    [preview],
  );
  const chosen = useMemo(
    () => importSelected(preview?.rows ?? [], selected),
    [preview, selected],
  );

  function toggle(timeId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(timeId)) next.delete(timeId);
      else next.add(timeId);
      return next;
    });
  }

  function toggleAll() {
    setSelected((current) =>
      current.size === selectableRows.length
        ? new Set()
        : new Set(selectableRows.map((row) => row.time_id)),
    );
  }

  async function onLink() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setStatus(await saveMspToken(token.trim()));
      setToken("");
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not link the token");
    } finally {
      setBusy(false);
    }
  }

  async function onUnlink() {
    if (!window.confirm("Unlink MySpeedPuzzling? Imported completions stay.")) return;
    setBusy(true);
    setError(null);
    try {
      await deleteMspToken();
      setPreview(null);
      setSelected(new Set());
      setStatus(await getMspStatus());
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not unlink");
    } finally {
      setBusy(false);
    }
  }

  async function onPreview() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await previewMspResults(workspaceId || undefined);
      setPreview(result);
      setSelected(
        new Set(
          result.rows
            .filter((row) => row.importable && !row.already_imported)
            .map((row) => row.time_id),
        ),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not load results");
      setPreview(null);
    } finally {
      setBusy(false);
    }
  }

  async function onImport() {
    if (chosen.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const report = await importMspResults(chosen, mode, workspaceId || undefined);
      setNotice(
        `Imported ${report.imported} completion${report.imported === 1 ? "" : "s"}` +
          (report.skipped_already_imported > 0
            ? ` · ${report.skipped_already_imported} already here`
            : "") +
          (report.skipped.length > 0 ? ` · ${report.skipped.length} skipped` : "") +
          ".",
      );
      const refreshed = await previewMspResults(workspaceId || undefined);
      setPreview(refreshed);
      setSelected(
        new Set(
          refreshed.rows
            .filter((row) => row.importable && !row.already_imported)
            .map((row) => row.time_id),
        ),
      );
      setStatus(await getMspStatus());
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not import");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card settings-section" data-testid="msp-panel">
      <h2>MySpeedPuzzling import</h2>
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

      {status === null ? (
        <p className="muted">Loading…</p>
      ) : !status.linked ? (
        <>
          <p className="form-hint">
            Bring your solve history in from{" "}
            <a
              href="https://myspeedpuzzling.com/en/for-developers"
              target="_blank"
              rel="noreferrer"
            >
              MySpeedPuzzling
            </a>
            . Create a personal access token in your profile settings there
            (accept their API fair-use policy first), then paste it below. The
            token is stored on your server and only for your account.
          </p>
          <form
            className="form-row"
            onSubmit={(event) => {
              event.preventDefault();
              void onLink();
            }}
          >
            <label>
              Personal access token
              <input
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="msp_pat_…"
                autoComplete="off"
                data-testid="msp-token-input"
              />
            </label>
            <button
              type="submit"
              className="btn"
              disabled={busy || token.trim().length < 8}
              data-testid="msp-link"
            >
              {busy ? "Linking…" : "Link account"}
            </button>
          </form>
        </>
      ) : (
        <>
          <p className="form-hint" data-testid="msp-linked-as">
            Linked as <strong>{status.account_name ?? status.token_masked}</strong> (
            {status.token_masked}) — {status.imported_completions} completion
            {status.imported_completions === 1 ? "" : "s"} imported so far.
          </p>
          <div className="form-row">
            <label>
              Import into
              <select
                value={workspaceId}
                onChange={(event) => setWorkspaceId(event.target.value)}
                data-testid="msp-workspace"
              >
                {workspaces.map((workspace) => (
                  <option key={workspace.id} value={workspace.id}>
                    {workspace.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Tag timed results as
              <select
                value={mode}
                onChange={(event) => setMode(event.target.value as MspImportMode)}
                data-testid="msp-mode"
              >
                {(["speed", "competition", "casual"] as MspImportMode[]).map((value) => (
                  <option key={value} value={value}>
                    {MODE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onPreview()}
              disabled={busy}
              data-testid="msp-load-results"
            >
              {busy && !preview ? "Loading…" : "Load results"}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => void onUnlink()}
              disabled={busy}
            >
              Unlink
            </button>
          </div>
          <p className="form-hint">
            Timed results import with the tag above; untimed (relax) solves always
            land as casual. Puzzles match the community catalog, and items are
            added to the chosen collection only if they are not there yet.
          </p>

          {preview ? (
            <div className="msp-preview" data-testid="msp-preview">
              <p className="form-hint">
                {preview.total} results · {preview.importable} ready to import ·{" "}
                {preview.already_imported} already here · {preview.skipped} not
                importable.
              </p>
              <div className="collection-table-wrap">
                <table className="collection-table">
                  <thead>
                    <tr>
                      <th>
                        <input
                          type="checkbox"
                          checked={
                            selectableRows.length > 0 &&
                            selected.size === selectableRows.length
                          }
                          onChange={toggleAll}
                          aria-label="Select all importable results"
                          data-testid="msp-select-all"
                        />
                      </th>
                      <th>Date</th>
                      <th>Puzzle</th>
                      <th>Pieces</th>
                      <th>Time</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((row) => {
                      const label = rowLabel(row);
                      const disabled = !row.importable || row.already_imported;
                      return (
                        <tr key={row.time_id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={selected.has(row.time_id)}
                              onChange={() => toggle(row.time_id)}
                              disabled={disabled}
                              aria-label={`Import ${row.puzzle_name}`}
                            />
                          </td>
                          <td>{row.finished_at ?? "—"}</td>
                          <td>
                            {row.puzzle_name}{" "}
                            <span className="muted">({row.manufacturer_name})</span>
                          </td>
                          <td>{row.pieces_count}</td>
                          <td>
                            {row.time_seconds === null
                              ? "untimed"
                              : formatDuration(row.time_seconds)}
                          </td>
                          <td>{label ? <span className="muted">{label}</span> : ""}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="form-actions">
                <button
                  type="button"
                  className="btn"
                  onClick={() => void onImport()}
                  disabled={busy || chosen.length === 0}
                  data-testid="msp-import"
                >
                  {busy
                    ? "Importing…"
                    : `Import selected (${chosen.length})`}
                </button>
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
