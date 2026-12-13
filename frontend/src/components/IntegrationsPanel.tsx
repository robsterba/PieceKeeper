import { useEffect, useState, type ReactNode } from "react";

import { ApiError } from "../api/client";
import {
  getIntegrations,
  probeIntegrations,
  type IntegrationsProbe,
  type IntegrationsStatus,
  type ProbeResult,
} from "../api/admin";

// The backend's default probe barcode (schemas.py): a well-formed EAN. The
// probe validates the pipeline, not puzzle knowledge — any barcode works.
const DEFAULT_BARCODE = "4005556244952";

function Chip({ tone, label, title }: { tone: string; label: string; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {label}
    </span>
  );
}

function ageLabel(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "never";
  if (seconds < 90) return `${Math.round(seconds)}s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m ago`;
  if (seconds < 129600) return `${Math.round(seconds / 3600)}h ago`;
  return `${Math.round(seconds / 86400)}d ago`;
}

/** ISO timestamp -> "3m ago"-style label for the last cached enrichment. */
function sinceLabel(iso: string | null | undefined): string {
  if (!iso) return "never";
  return ageLabel((Date.now() - new Date(iso).getTime()) / 1000);
}

function entries(map: Record<string, number> | null | undefined): string[] {
  return Object.entries(map ?? {}).map(([key, count]) => `${key}: ${count}`);
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="admin-user-row">
      <div className="feedback-meta">
        <strong>{label}</strong>
      </div>
      <div className="feedback-meta">{children}</div>
    </div>
  );
}

const PROBE_TONES: Record<ProbeResult["status"], string> = {
  ok: "completed",
  no_match: "in_progress",
  error: "error",
  skipped: "unopened",
};

/** Admin integration diagnostics (v0.12): is every lookup piece configured
 * and alive? The snapshot loads for free; "Run live check" exercises each
 * configured provider once (the serper check spends one search credit). */
export function IntegrationsPanel() {
  const [status, setStatus] = useState<IntegrationsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [barcode, setBarcode] = useState(DEFAULT_BARCODE);
  const [probe, setProbe] = useState<IntegrationsProbe | null>(null);
  const [probing, setProbing] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getIntegrations()
      .then((snapshot) => {
        if (!cancelled) setStatus(snapshot);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load the integration status");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function runProbe() {
    setProbing(true);
    setProbeError(null);
    try {
      setProbe(await probeIntegrations(barcode));
    } catch (err) {
      setProbeError(
        err instanceof ApiError ? err.detail : "The live check failed",
      );
    } finally {
      setProbing(false);
    }
  }

  const sidecar = status?.sidecar;
  const worker = status?.worker;
  const enrichment = status?.enrichment;

  return (
    <div className="card settings-section" data-testid="integrations-card">
      <h2>Integrations</h2>
      <p className="form-hint">
        Is the lookup pipeline configured and healthy? The status below loads
        without spending quota; the live check exercises each configured
        provider once (the serper check spends one search credit).
      </p>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
      {status === null && !error ? (
        <p className="empty-state">Loading…</p>
      ) : null}
      {status ? (
        <div className="form-stack">
          <Row label="Lookup providers">
            {status.providers.length === 0 ? (
              <span className="muted">none configured (LOOKUP_PROVIDERS is empty)</span>
            ) : (
              status.providers.map((provider) => (
                <span key={provider.name} className="feedback-meta">
                  {provider.configured ? (
                    <Chip tone="completed" label={provider.name} />
                  ) : (
                    <>
                      <Chip
                        tone="error"
                        label={provider.name}
                        title={provider.error ?? undefined}
                      />
                      <span className="muted">{provider.error}</span>
                    </>
                  )}
                </span>
              ))
            )}
          </Row>
          <Row label="Sidecar">
            {!sidecar?.configured ? (
              <>
                <Chip tone="unopened" label="not wired" title={sidecar?.error ?? undefined} />
                <span className="muted">{sidecar?.error}</span>
              </>
            ) : sidecar.reachable ? (
              <>
                <Chip tone="completed" label="reachable" />
                <span className="muted">
                  {sidecar.corpus} barcodes · {sidecar.misses} cached misses
                  {sidecar.latency_ms !== null ? ` · ${sidecar.latency_ms}ms` : ""}
                  {entries(sidecar.by_source).length
                    ? ` · sources ${entries(sidecar.by_source).join(", ")}`
                    : ""}
                </span>
                {(sidecar.upstreams ?? []).map((upstream) => (
                  <Chip
                    key={upstream.name}
                    tone={upstream.configured ? "completed" : "unopened"}
                    label={upstream.name}
                    title={upstream.configured ? "in the upstream chain" : "not configured"}
                  />
                ))}
              </>
            ) : (
              <>
                <Chip tone="error" label="unreachable" />
                <span className="muted">{sidecar.error}</span>
              </>
            )}
          </Row>
          <Row label="Worker">
            {worker?.error ? (
              <>
                <Chip tone="error" label="unknown" />
                <span className="muted">{worker.error}</span>
              </>
            ) : (
              <>
                <Chip tone={worker?.alive ? "completed" : "error"} label={worker?.alive ? "alive" : "not running"} />
                <span className="muted">
                  heartbeat {ageLabel(worker?.last_heartbeat_age_seconds)} · queue:{" "}
                  {worker?.todo ?? 0} waiting, {worker?.doing ?? 0} running,{" "}
                  {worker?.failed ?? 0} failed
                  {worker?.oldest_todo_age_seconds != null
                    ? ` · oldest waiting ${ageLabel(worker.oldest_todo_age_seconds)}`
                    : ""}
                </span>
              </>
            )}
          </Row>
          <Row label="Enrichment">
            {worker?.error ? null : (
              <span className="muted">
                {enrichment?.cached_lookups ?? 0} barcodes checked ·{" "}
                {enrichment?.found ?? 0} answered
                {entries(enrichment?.by_provider).length
                  ? ` (${entries(enrichment?.by_provider).join(", ")})`
                  : ""}{" "}
                · last activity {sinceLabel(enrichment?.last_completed_at)}
              </span>
            )}
          </Row>
        </div>
      ) : null}
      <div className="admin-user-row">
        <div className="feedback-meta">
          <label htmlFor="probe-barcode" className="muted">
            Live check barcode
          </label>
          <input
            id="probe-barcode"
            data-testid="probe-barcode"
            value={barcode}
            onChange={(event) => setBarcode(event.target.value)}
            inputMode="numeric"
          />
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-small"
          data-testid="probe-run"
          onClick={() => void runProbe()}
          disabled={probing || barcode.trim() === ""}
        >
          {probing ? "Checking…" : "Run live check"}
        </button>
      </div>
      {probeError ? (
        <p className="form-error" role="alert">
          {probeError}
        </p>
      ) : null}
      {probe ? (
        <div className="form-stack">
          <Row label={`Live check — ${probe.barcode}`}>
            <span className="muted">per-provider results below</span>
          </Row>
          {probe.results.map((result) => (
            <Row key={result.name} label={result.name}>
              <Chip tone={PROBE_TONES[result.status]} label={result.status.replace("_", " ")} />
              <span className="muted">
                {result.latency_ms}ms{result.detail ? ` · ${result.detail}` : ""}
              </span>
            </Row>
          ))}
          {probe.results.length === 0 ? (
            <Row label="results">
              <span className="muted">no providers configured to check</span>
            </Row>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
