import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiFetch, clearAuth, storeAuth } from "../src/api/client";

// v0.15.1 single-flight refresh: a burst of 401s (several sections firing at
// an expired access token — exactly what greets a just-redeployed API) must
// share ONE rotation. Each request racing its own refresh presented the
// server a just-revoked token and wiped the whole session; the server-side
// grace window covers tabs, this covers requests within a tab.

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// A stateful API stand-in: only the access token issued by the latest
// refresh is accepted; everything else 401s.
let validAccess: string;
let refreshCount: number;

function stubApi({
  refreshStatus = 200,
}: { refreshStatus?: number } = {}) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    if (url === "/api/v1/auth/refresh") {
      refreshCount += 1;
      if (refreshStatus !== 200) {
        return jsonResponse({ detail: "refresh token already revoked" }, refreshStatus);
      }
      validAccess = `fresh-${refreshCount}`;
      return jsonResponse({
        access_token: validAccess,
        refresh_token: `refresh-${refreshCount}`,
      });
    }
    const auth = (init.headers as Headers).get("Authorization");
    return auth === `Bearer ${validAccess}`
      ? jsonResponse({ ok: true })
      : jsonResponse({ detail: "unauthorized" }, 401);
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => {
  validAccess = "never-issued";
  refreshCount = 0;
  storeAuth({ access_token: "expired-access", refresh_token: "refresh-one" });
});

afterEach(() => {
  clearAuth();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("single-flight refresh", () => {
  it("one refresh backs a burst of concurrent 401s, and every caller retries", async () => {
    const fetch = stubApi();

    const [a, b, c] = await Promise.all([
      apiFetch("/api/v1/collection/items"),
      apiFetch("/api/v1/workspaces"),
      apiFetch("/api/v1/stats"),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(c.status).toBe(200);
    // 3 originals + 1 refresh + 3 retries — never one refresh per caller.
    expect(fetch).toHaveBeenCalledTimes(7);
    const refreshCalls = fetch.mock.calls.filter(([url]) => url === "/api/v1/auth/refresh");
    expect(refreshCalls).toHaveLength(1);
    expect(JSON.parse(refreshCalls[0][1].body as string)).toEqual({
      refresh_token: "refresh-one",
    });
  });

  it("a failed refresh clears the session once and answers 401 to every caller", async () => {
    const fetch = stubApi({ refreshStatus: 401 });

    const [a, b] = await Promise.all([
      apiFetch("/api/v1/collection/items"),
      apiFetch("/api/v1/workspaces"),
    ]);

    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(window.localStorage.getItem("piecekeeper-auth")).toBeNull();
    const refreshCalls = fetch.mock.calls.filter(([url]) => url === "/api/v1/auth/refresh");
    expect(refreshCalls).toHaveLength(1);
  });

  it("a later 401 starts a new flight once the shared one has settled", async () => {
    const fetch = stubApi();

    await apiFetch("/api/v1/first");
    // The rotated token expires in turn; the next burst must rotate again,
    // not await the already-settled shared promise.
    storeAuth({ access_token: "expired-again", refresh_token: "refresh-1" });
    const second = await apiFetch("/api/v1/second");

    expect(second.status).toBe(200);
    const refreshCalls = fetch.mock.calls.filter(([url]) => url === "/api/v1/auth/refresh");
    expect(refreshCalls).toHaveLength(2);
    expect(JSON.parse(refreshCalls[1][1].body as string)).toEqual({
      refresh_token: "refresh-1",
    });
  });
});
