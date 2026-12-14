import type { components } from "./schema";

export type TokenPair = components["schemas"]["TokenPair"];
export type UserRead = components["schemas"]["UserRead"];

const AUTH_KEY = "piecekeeper-auth";

interface StoredAuth {
  access_token: string;
  refresh_token: string;
}

export class ApiError extends Error {
  status: number;
  detail: string;

  constructor(status: number, detail: string) {
    super(detail);
    this.status = status;
    this.detail = detail;
  }
}

export function getStoredAuth(): StoredAuth | null {
  const raw = localStorage.getItem(AUTH_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredAuth;
    if (parsed.access_token && parsed.refresh_token) return parsed;
  } catch {
    /* fall through */
  }
  localStorage.removeItem(AUTH_KEY);
  return null;
}

export function storeAuth(auth: StoredAuth): void {
  localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
}

export function clearAuth(): void {
  localStorage.removeItem(AUTH_KEY);
}

async function request(
  path: string,
  init: RequestInit,
  auth: StoredAuth | null,
  allowRetry: boolean,
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (auth) headers.set("Authorization", `Bearer ${auth.access_token}`);
  const response = await fetch(path, { ...init, headers });

  if (response.status === 401 && auth && allowRetry) {
    const refreshed = await refreshSession(auth.refresh_token);
    if (refreshed) return request(path, init, refreshed, false);
    clearAuth();
  }
  return response;
}

// One refresh at a time (v0.15.1): a page with several sections firing at an
// expired access token 401s together, and each request racing its own
// rotation made every loser present a just-revoked token — which ended the
// whole session. The shared promise serializes them behind one rotation;
// the server-side grace window covers the same race across browser tabs.
let refreshInFlight: Promise<StoredAuth | null> | null = null;

function refreshSession(refreshToken: string): Promise<StoredAuth | null> {
  if (!refreshInFlight) {
    refreshInFlight = tryRefresh(refreshToken).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

async function tryRefresh(refreshToken: string): Promise<StoredAuth | null> {
  const response = await fetch("/api/v1/auth/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: refreshToken }),
  });
  if (!response.ok) return null;
  const tokens = (await response.json()) as TokenPair;
  const auth = {
    access_token: tokens.access_token,
    refresh_token: tokens.refresh_token,
  };
  storeAuth(auth);
  return auth;
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  return request(path, init, getStoredAuth(), true);
}

/** Fetch helper that throws ApiError on non-2xx and parses JSON. */
export async function apiJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const response = await apiFetch(path, init);
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      /* keep statusText */
    }
    throw new ApiError(response.status, detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export function jsonInit(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}
