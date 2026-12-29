import type { components } from "./schema";
import { apiJson } from "./client";

export type ShareOut = components["schemas"]["ShareOut"];
export type SharedPayloadOut = components["schemas"]["SharedPayloadOut"];

export type ShareKind = "collection" | "stats";

/** Create a public read-only share link (owner only). */
export async function createShare(workspaceId: string, kind: ShareKind): Promise<ShareOut> {
  return apiJson<ShareOut>(
    "/api/v1/share",
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ workspace_id: workspaceId, kind }) },
  );
}

/** Links for workspaces the current user owns, including revoked ones. */
export async function listShares(): Promise<ShareOut[]> {
  return apiJson<ShareOut[]>("/api/v1/share");
}

/** Revoke a share link; the token stops resolving publicly. */
export async function revokeShare(token: string): Promise<void> {
  await apiJson<void>(`/api/v1/share/${token}`, { method: "DELETE" });
}

/** Public share payload. Works logged out: no stored auth, no auth header. */
export async function getShared(token: string): Promise<SharedPayloadOut> {
  return apiJson<SharedPayloadOut>(`/api/v1/share/${token}`);
}
