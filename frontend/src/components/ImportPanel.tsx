import { useRef, useState } from "react";

import { ApiError } from "../api/client";
import { importCollectionCsv, type ImportReportOut } from "../api/collection";

const TEMPLATE =
  "brand,title,piece_count,barcode,artist,dimensions,image_url," +
  "status,storage_location,missing_pieces,your_rating," +
  "borrower,lent_out_at,notes,tags\n" +
  "Ravensburger,Blossom Bounty,1000,4001234567890,,,,completed,Shelf 1,0,4,,,Favorite,flowers; spring\n";

/** CSV import panel (v0.4.0): one file in, a row-by-row report out. Rows land
 * in the personal workspace through the add pipeline, so barcodes reuse
 * existing catalog entries. A bad row never aborts the batch. v0.9.0: lives
 * on Settings; onImported lets a host page refresh after a good batch. */
export function ImportPanel({ onImported }: { onImported?: () => void }) {
  const [report, setReport] = useState<ImportReportOut | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  async function onPick(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    setReport(null);
    try {
      const result = await importCollectionCsv(file);
      setReport(result);
      if (result.imported > 0) onImported?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not import the file");
    } finally {
      setBusy(false);
      event.target.value = ""; // allow re-picking the same file
    }
  }

  function downloadTemplate() {
    const blob = new Blob([TEMPLATE], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "piecekeeper-import-template.csv";
    anchor.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="card form-stack">
      <h2>Import CSV</h2>
      <p className="form-hint">
        Adds every row to your personal workspace — barcodes reuse existing
        catalog entries. Headers are case-insensitive; brand, title, and
        piece_count are required. A PieceKeeper CSV export works as-is.
      </p>
      <div className="form-row">
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => fileRef.current?.click()}
          disabled={busy}
        >
          {busy ? "Importing…" : "Choose CSV file"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv"
          hidden
          onChange={(e) => void onPick(e)}
        />
        <button type="button" className="btn btn-secondary" onClick={downloadTemplate}>
          Download template
        </button>
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {report ? (
        <div role="status">
          <p>
            Imported {report.imported} item{report.imported === 1 ? "" : "s"}
            {report.failed > 0 ? `, ${report.failed} row${report.failed === 1 ? "" : "s"} failed` : ""}.
          </p>
          {report.errors.length > 0 ? (
            <ul className="muted">
              {report.errors.map((rowError) => (
                <li key={`${rowError.row}-${rowError.reason}`}>
                  Row {rowError.row}: {rowError.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
