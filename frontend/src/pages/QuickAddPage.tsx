import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";

import { ApiError } from "../api/client";
import { lookupUrl } from "../api/urlIngest";
import { ScanPanel } from "../components/ScanPanel";
import { getQuickAddMode } from "../prefs";

const URL_MISS_REASONS: Record<string, string> = {
  timeout: "That page took too long to load.",
  blocked: "That store blocked the request — big marketplaces often do.",
  not_html: "That link is not a product page.",
};

/** Add-by-URL panel: paste a store link, fetch the details, and finish on
 * the add form — which opens prefilled so nothing is retyped. A miss is a
 * normal outcome (build brief); the manual form is one tap away. */
function UrlPanel() {
  const navigate = useNavigate();
  const [storeUrl, setStoreUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onFetch(event: FormEvent) {
    event.preventDefault();
    const url = storeUrl.trim();
    if (!url || busy) return;
    setBusy(true);
    setError(null);
    try {
      const out = await lookupUrl(url);
      if (out.status === "found") {
        // Hand the pulled details to the add form; it opens prefilled.
        navigate("/items/new", { state: { prefill: out } });
      } else {
        setError(
          `${URL_MISS_REASONS[out.reason ?? ""] ?? "Could not read that page."} You can add the puzzle manually.`,
        );
      }
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.detail
          : "Could not read that page. You can add the puzzle manually.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card form-stack">
      <form className="form-row" onSubmit={onFetch}>
        <label>
          Store URL
          <input
            type="text"
            name="store_url"
            inputMode="url"
            placeholder="https://shop.example.com/puzzle"
            value={storeUrl}
            onChange={(e) => setStoreUrl(e.target.value)}
          />
        </label>
        <button type="submit" className="btn" disabled={busy}>
          {busy ? "Fetching…" : "Fetch details"}
        </button>
      </form>
      {error ? (
        <p className="form-error" role="alert">
          {error}{" "}
          <Link to="/items/new" className="btn btn-secondary btn-small">
            Add manually
          </Link>
        </p>
      ) : null}
    </div>
  );
}

/** Quick Add: the fast path hub (v0.9.x). The panels it shows follow the
 * Quick Add preference in Settings — add by URL, scan/enter a UPC, or both. */
export function QuickAddPage() {
  const mode = getQuickAddMode();
  const showUrl = mode === "both" || mode === "url";
  const showScan = mode === "both" || mode === "scan";

  return (
    <div className="page page-narrow">
      <div className="page-head">
        <h1>Quick Add</h1>
      </div>

      {showUrl ? (
        <section className="quick-add-section">
          <h2>Add by URL</h2>
          <UrlPanel />
        </section>
      ) : null}

      {showScan ? (
        <section className="quick-add-section">
          <h2>Scan or enter UPC</h2>
          <ScanPanel />
        </section>
      ) : null}

      <p className="muted">
        Prefer the full form?{" "}
        <Link to="/items/new">Add a puzzle manually</Link> — or change which
        panels appear here in <Link to="/settings">Settings</Link>.
      </p>
    </div>
  );
}
