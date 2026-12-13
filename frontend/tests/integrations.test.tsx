import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IntegrationsPanel } from "../src/components/IntegrationsPanel";
import { ApiError } from "../src/api/client";
import type { IntegrationsStatus } from "../src/api/admin";

vi.mock("../src/api/admin", () => ({
  getIntegrations: vi.fn(),
  probeIntegrations: vi.fn(),
}));

import { getIntegrations, probeIntegrations } from "../src/api/admin";

function statusFixture(
  overrides: Partial<IntegrationsStatus> = {},
): IntegrationsStatus {
  return {
    providers: [
      { name: "http", configured: true, error: null },
      { name: "serper", configured: true, error: null },
    ],
    sidecar: {
      configured: true,
      reachable: true,
      corpus: 2801,
      misses: 12,
      by_source: { uhtt: 2800, eandb: 1 },
      upstreams: [
        { name: "upcitemdb", configured: true },
        { name: "eandb", configured: false },
      ],
      latency_ms: 11,
      error: null,
    },
    worker: {
      alive: true,
      last_heartbeat_age_seconds: 4,
      todo: 0,
      doing: 0,
      failed: 0,
      oldest_todo_age_seconds: null,
      error: null,
    },
    enrichment: {
      cached_lookups: 9,
      found: 6,
      by_provider: { http: 5, serper: 1 },
      last_completed_at: "2026-06-01T10:00:00Z",
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getIntegrations).mockResolvedValue(statusFixture());
});

describe("IntegrationsPanel", () => {
  it("shows the whole pipeline at a glance", async () => {
    render(<IntegrationsPanel />);

    expect(await screen.findByText("Lookup providers")).toBeVisible();
    expect(screen.getByText("http")).toHaveClass("badge-completed");
    expect(screen.getByText("serper")).toHaveClass("badge-completed");
    expect(screen.getByText("reachable")).toHaveClass("badge-completed");
    expect(screen.getByText(/2801 barcodes · 12 cached misses/)).toBeVisible();
    expect(screen.getByText(/sources uhtt: 2800, eandb: 1/)).toBeVisible();
    // The sidecar reports its own upstream chain.
    expect(screen.getByText("upcitemdb")).toHaveClass("badge-completed");
    expect(screen.getByText("eandb")).toHaveClass("badge-unopened");
    expect(screen.getByText("alive")).toHaveClass("badge-completed");
    expect(screen.getByText(/heartbeat 4s ago/)).toBeVisible();
    expect(screen.getByText(/9 barcodes checked · 6 answered/)).toBeVisible();
    expect(screen.getByText(/\(http: 5, serper: 1\)/)).toBeVisible();
    expect(screen.getByText(/last activity/)).toBeVisible();
  });

  it("flags misconfiguration instead of hiding it", async () => {
    vi.mocked(getIntegrations).mockResolvedValue(
      statusFixture({
        providers: [
          {
            name: "serper",
            configured: false,
            error: 'The "serper" provider needs LOOKUP_SERPER_KEY',
          },
        ],
        sidecar: {
          configured: true,
          reachable: false,
          corpus: null,
          misses: null,
          by_source: null,
          upstreams: null,
          latency_ms: null,
          error: "Connect error: sidecar is down",
        },
        worker: {
          alive: false,
          last_heartbeat_age_seconds: null,
          todo: 3,
          doing: 0,
          failed: 1,
          oldest_todo_age_seconds: 900,
          error: null,
        },
      }),
    );
    render(<IntegrationsPanel />);

    expect(await screen.findByText("serper")).toHaveClass("badge-error");
    expect(screen.getByText(/LOOKUP_SERPER_KEY/)).toBeVisible();
    expect(screen.getByText("unreachable")).toHaveClass("badge-error");
    expect(screen.getByText(/sidecar is down/)).toBeVisible();
    expect(screen.getByText("not running")).toHaveClass("badge-error");
    expect(screen.getByText(/3 waiting, 0 running, 1 failed/)).toBeVisible();
    expect(screen.getByText(/oldest waiting 15m ago/)).toBeVisible();
  });

  it("treats an unwired sidecar as information, not an error", async () => {
    vi.mocked(getIntegrations).mockResolvedValue(
      statusFixture({
        sidecar: {
          configured: false,
          reachable: null,
          corpus: null,
          misses: null,
          by_source: null,
          upstreams: null,
          latency_ms: null,
          error: 'The "http" provider is not in LOOKUP_PROVIDERS',
        },
      }),
    );
    render(<IntegrationsPanel />);

    expect(await screen.findByText("not wired")).toHaveClass("badge-unopened");
    expect(screen.getByText(/LOOKUP_PROVIDERS/)).toBeVisible();
  });

  it("runs the live check with the entered barcode and reports results", async () => {
    vi.mocked(probeIntegrations).mockResolvedValue({
      barcode: "4001234567890",
      results: [
        {
          name: "http",
          status: "ok",
          latency_ms: 12,
          detail: "reachable — corpus holds 2801 rows",
        },
        {
          name: "serper",
          status: "no_match",
          latency_ms: 900,
          detail: "no answer for 4001234567890 — the pipeline works",
        },
      ],
    });
    const user = userEvent.setup();
    render(<IntegrationsPanel />);

    const input = await screen.findByTestId("probe-barcode");
    await user.clear(input);
    await user.type(input, "4001234567890");
    await user.click(screen.getByTestId("probe-run"));

    await waitFor(() =>
      expect(probeIntegrations).toHaveBeenCalledWith("4001234567890"),
    );
    expect(await screen.findByText(/corpus holds 2801 rows/)).toBeVisible();
    expect(screen.getByText("no match")).toHaveClass("badge-in_progress");
    expect(screen.getByText(/900ms/)).toBeVisible();
  });

  it("shows probe failures inline", async () => {
    vi.mocked(probeIntegrations).mockRejectedValue(
      new ApiError(502, "Bad gateway"),
    );
    const user = userEvent.setup();
    render(<IntegrationsPanel />);

    await user.click(await screen.findByTestId("probe-run"));

    expect(await screen.findByText("Bad gateway")).toBeVisible();
  });
});
