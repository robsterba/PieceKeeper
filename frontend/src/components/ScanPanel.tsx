import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ApiError } from "../api/client";
import {
  confirmPuzzle,
  correctPuzzle,
  flagPuzzle,
  lookupBarcode,
  type LookupOut,
  type PuzzleOut,
} from "../api/catalog";
import { addItem } from "../api/collection";
import { listWorkspaces } from "../api/workspaces";
import {
  barcodeDetectorSupported,
  openBarcodeScanner,
  type BarcodeScanner,
} from "../scanner/barcode";

type ScanState = "starting" | "scanning" | "lookup" | "camera-error";

/** The camera <video> with its lifecycle tied to the element: opens on
 * mount, releases the stream on unmount, pauses the moment a lookup
 * starts (no double scans, no camera light while the request runs).
 *
 * The camera used to open in a ScanPanel-level effect with stable deps,
 * which ran exactly once per page — so "Scan something else" remounted
 * a fresh <video> that nothing ever reopened, and the panel hung on
 * "Starting camera…" until the page was reloaded (seen on Android).
 * Mounting the camera as its own component makes React's element
 * lifecycle do the bookkeeping. */
function ScanCamera({
  paused,
  onBarcode,
  onReady,
  onError,
}: {
  paused: boolean;
  onBarcode: (barcode: string) => void;
  onReady: () => void;
  onError: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const scannerRef = useRef<BarcodeScanner | null>(null);

  useEffect(() => {
    let cancelled = false;
    const video = videoRef.current;
    if (!video) return;
    (async () => {
      try {
        const scanner = await openBarcodeScanner(video);
        if (cancelled) {
          scanner.stop();
          return;
        }
        scannerRef.current = scanner;
        await scanner.start(onBarcode);
        if (!cancelled) onReady();
      } catch {
        if (!cancelled) onError();
      }
    })();
    return () => {
      cancelled = true;
      scannerRef.current?.stop();
      scannerRef.current = null;
    };
  }, [onBarcode, onReady, onError]);

  useEffect(() => {
    if (paused) {
      scannerRef.current?.stop();
      scannerRef.current = null;
    }
  }, [paused]);

  return <video ref={videoRef} playsInline muted className="scan-video" />;
}

interface CorrectForm {
  brand: string;
  title: string;
  piece_count: string;
  artist: string;
  dimensions: string;
}

function prefillCorrectForm(puzzle: PuzzleOut): CorrectForm {
  return {
    brand: puzzle.brand,
    title: puzzle.title,
    piece_count: String(puzzle.piece_count),
    artist: puzzle.artist ?? "",
    dimensions: puzzle.dimensions ?? "",
  };
}

/** The barcode panel of Quick Add (plan §6): camera first, manual entry as
 * the always-present fallback. A miss is a normal outcome — the fast manual
 * path keeps the "add in under 30 seconds" promise (§13: "not found" is
 * normal).
 *
 * Phase 4: an unverified community entry can be confirmed on the spot, or
 * corrected — a non-contributor's correction verifies it (plan §6 step 6). */
export function ScanPanel() {
  const navigate = useNavigate();
  const [state, setState] = useState<ScanState>("starting");
  const [manual, setManual] = useState("");
  // The barcode the current lookup was for, camera-detected or typed: the
  // manual-add links carry it so the create form is prefilled either way.
  const [scanned, setScanned] = useState("");
  const [result, setResult] = useState<LookupOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  // Phase 4 community state
  const [myWorkspaceIds, setMyWorkspaceIds] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [correctForm, setCorrectForm] = useState<CorrectForm | null>(null);
  const [flagging, setFlagging] = useState(false);
  const [flagReason, setFlagReason] = useState("");

  useEffect(() => {
    let cancelled = false;
    listWorkspaces()
      .then((workspaces) => {
        if (!cancelled) setMyWorkspaceIds(workspaces.map((w) => w.id));
      })
      .catch(() => {
        if (!cancelled) setMyWorkspaceIds([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const onBarcode = useCallback(async (barcode: string) => {
    // "lookup" pauses the camera (ScanCamera) while the request runs; the
    // stream fully releases when the result unmounts the scan view.
    setScanned(barcode);
    setState("lookup");
    setError(null);
    setNotice(null);
    try {
      setResult(await lookupBarcode(barcode));
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Lookup failed — try again");
      setResult(null);
    }
  }, []);

  // "scanning" only ever follows "starting": a camera that finishes
  // opening after the flow moved on (slow getUserMedia racing a fast
  // manual lookup) must not flip the state back.
  const onCameraReady = useCallback(
    () => setState((s) => (s === "starting" ? "scanning" : s)),
    [],
  );
  const onCameraError = useCallback(() => setState("camera-error"), []);

  async function onManualLookup(event: React.FormEvent) {
    event.preventDefault();
    const barcode = manual.trim();
    if (!barcode) return;
    await onBarcode(barcode);
  }

  async function addToCollection() {
    if (!result?.puzzle) return;
    setAdding(true);
    setError(null);
    try {
      const item = await addItem({
        puzzle_id: result.puzzle.id,
        status: "unopened",
        missing_pieces: 0,
        tags: [],
      });
      navigate(`/items/${item.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not add the puzzle");
      setAdding(false);
    }
  }

  const puzzle = result?.puzzle ?? null;
  const ownContribution =
    puzzle?.workspace_id != null && (myWorkspaceIds ?? []).includes(puzzle.workspace_id);
  // Anyone may correct an unverified entry; only a non-contributor may confirm.
  const canConfirm = puzzle != null && !puzzle.verified && !ownContribution;
  const canCorrect = puzzle != null && !puzzle.verified;

  function applyPuzzleUpdate(updated: PuzzleOut) {
    if (!result) return;
    setResult({
      ...result,
      puzzle: updated,
      source: updated.verified ? "catalog" : result.source,
      confidence: updated.verified ? 1 : result.confidence,
    });
  }

  async function onConfirm() {
    if (!puzzle) return;
    setConfirming(true);
    setError(null);
    try {
      applyPuzzleUpdate(await confirmPuzzle(puzzle.id));
      setNotice("Thanks — you verified this entry for every future scan.");
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not confirm the entry");
    } finally {
      setConfirming(false);
    }
  }

  function startCorrecting() {
    if (!puzzle) return;
    setCorrectForm(prefillCorrectForm(puzzle));
    setCorrecting(true);
    setNotice(null);
  }

  async function onCorrectSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!puzzle || !correctForm) return;
    setError(null);
    try {
      applyPuzzleUpdate(
        await correctPuzzle(puzzle.id, {
          brand: correctForm.brand.trim(),
          title: correctForm.title.trim(),
          piece_count: Number(correctForm.piece_count),
          artist: correctForm.artist.trim() || null,
          dimensions: correctForm.dimensions.trim() || null,
        }),
      );
      setCorrecting(false);
      setNotice(
        ownContribution
          ? "Details updated — the entry stays unverified until another puzzler confirms it."
          : "Thanks — your correction verified this entry for every future scan.",
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not save the correction");
    }
  }

  async function onFlagSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!puzzle) return;
    setError(null);
    try {
      await flagPuzzle(puzzle.id, flagReason);
      setFlagging(false);
      setFlagReason("");
      setNotice("Reported — a moderator will take a look. Thanks for the help.");
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not send the report");
    }
  }

  function rescan() {
    setResult(null);
    setError(null);
    setNotice(null);
    setManual("");
    setConfirming(false);
    setCorrecting(false);
    setCorrectForm(null);
    setFlagging(false);
    setFlagReason("");
    setState("starting");
  }

  const barcode = result?.puzzle?.barcode ?? (result ? scanned : null);

  return (
    <div className="card form-stack scan-card">
        {result ? null : (
          <>
            <div className="scan-video-wrap" data-scan-state={state}>
              <ScanCamera
                paused={state === "lookup"}
                onBarcode={onBarcode}
                onReady={onCameraReady}
                onError={onCameraError}
              />
              {state === "starting" ? <p className="scan-hint">Starting camera…</p> : null}
              {state === "scanning" ? (
                <p className="scan-hint">Point at the puzzle box barcode…</p>
              ) : null}
              {state === "lookup" ? <p className="scan-hint">Looking up…</p> : null}
              {state === "camera-error" ? (
                <p className="scan-hint">
                  Camera unavailable. Type the barcode digits below instead.
                </p>
              ) : null}
            </div>
            <p className="muted scan-support">
              {barcodeDetectorSupported()
                ? "Using the device barcode detector."
                : "Using the ZXing fallback scanner."}
            </p>
          </>
        )}

        {result ? (
          result.status === "found" && result.puzzle ? (
            <div className="scan-result">
              <h2>Found a match</h2>
              <p className="scan-match-title">
                <strong>{result.puzzle.brand}</strong> — {result.puzzle.title}
              </p>
              <p className="muted">
                {result.puzzle.piece_count} pieces
                {result.puzzle.artist ? ` · ${result.puzzle.artist}` : ""}
                {result.source === "catalog"
                  ? " · verified catalog entry"
                  : " · community entry — check the details"}
              </p>

              {result.source !== "catalog" && ownContribution ? (
                <p className="muted">
                  Your contribution — the next puzzler who scans it can verify the
                  details.
                </p>
              ) : null}

              {canCorrect ? (
                <div className="form-stack">
                  <div className="form-row">
                    {canConfirm ? (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void onConfirm()}
                        disabled={confirming}
                      >
                        {confirming ? "Verifying…" : "Details look right — confirm"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={startCorrecting}
                    >
                      Fix details
                    </button>
                  </div>
                  {correcting && correctForm ? (
                    <form className="form-stack" onSubmit={(e) => void onCorrectSubmit(e)}>
                      <label>
                        Brand
                        <input
                          value={correctForm.brand}
                          onChange={(e) =>
                            setCorrectForm({ ...correctForm, brand: e.target.value })
                          }
                          data-testid="correct-brand"
                          required
                        />
                      </label>
                      <label>
                        Title
                        <input
                          value={correctForm.title}
                          onChange={(e) =>
                            setCorrectForm({ ...correctForm, title: e.target.value })
                          }
                          data-testid="correct-title"
                          required
                        />
                      </label>
                      <label>
                        Pieces
                        <input
                          type="number"
                          min={1}
                          value={correctForm.piece_count}
                          onChange={(e) =>
                            setCorrectForm({ ...correctForm, piece_count: e.target.value })
                          }
                          data-testid="correct-pieces"
                          required
                        />
                      </label>
                      <label>
                        Artist
                        <input
                          value={correctForm.artist}
                          onChange={(e) =>
                            setCorrectForm({ ...correctForm, artist: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Finished size
                        <input
                          value={correctForm.dimensions}
                          onChange={(e) =>
                            setCorrectForm({ ...correctForm, dimensions: e.target.value })
                          }
                        />
                      </label>
                      <div className="form-row">
                        <button type="submit" className="btn">
                          Save correction
                        </button>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => setCorrecting(false)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>
              ) : null}

              {result.source === "catalog" ? (
                flagging ? (
                  <form className="form-stack" onSubmit={(e) => void onFlagSubmit(e)}>
                    <label>
                      What is wrong?
                      <textarea
                        value={flagReason}
                        onChange={(e) => setFlagReason(e.target.value)}
                        rows={2}
                        data-testid="flag-reason"
                        required
                      />
                    </label>
                    <div className="form-row">
                      <button type="submit" className="btn">
                        Send report
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setFlagging(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </form>
                ) : (
                  <p className="muted">
                    Something wrong with this entry?{" "}
                    <button
                      type="button"
                      className="btn-link"
                      onClick={() => setFlagging(true)}
                    >
                      Flag it for review
                    </button>
                  </p>
                )
              ) : null}

              {notice ? (
                <p className="banner banner-ok" role="status">
                  {notice}
                </p>
              ) : null}

              <div className="form-row">
                <button
                  type="button"
                  className="btn"
                  onClick={() => void addToCollection()}
                  disabled={adding}
                >
                  {adding ? "Adding…" : "Add to collection"}
                </button>
                <button type="button" className="btn btn-secondary" onClick={rescan}>
                  Scan again
                </button>
              </div>
              <p className="muted">
                Not this puzzle?{" "}
                <Link to={`/items/new?barcode=${encodeURIComponent(barcode ?? "")}`}>
                  Add it manually
                </Link>
              </p>
            </div>
          ) : (
            <div className="scan-result">
              <h2>No match yet</h2>
              <p>
                That is normal for puzzles — most barcodes are not in any
                product database yet. Add it manually and the scan will
                match next time.
              </p>
              <div className="form-row">
                <Link
                  to={`/items/new?barcode=${encodeURIComponent(barcode ?? "")}`}
                  className="btn"
                >
                  Add manually with this barcode
                </Link>
                <button type="button" className="btn btn-secondary" onClick={rescan}>
                  Scan something else
                </button>
              </div>
            </div>
          )
        ) : null}

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}

        {result ? null : (
          <form className="scan-manual" onSubmit={(e) => void onManualLookup(e)}>
            <label>
              Or type the barcode
              <div className="form-row">
                <input
                  value={manual}
                  onChange={(e) => setManual(e.target.value)}
                  inputMode="numeric"
                  placeholder="e.g. 4005556123456"
                  data-testid="manual-barcode"
                />
                <button type="submit" className="btn" disabled={state === "lookup"}>
                  Look up
                </button>
              </div>
            </label>
            <p className="muted">
              No scanner handy?{" "}
              <Link to="/items/new" className="btn btn-secondary btn-small">
                Add a puzzle manually
              </Link>
            </p>
          </form>
      )}
    </div>
  );
}
