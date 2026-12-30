import type { components } from "./schema";
import { apiJson, jsonInit } from "./client";

export type AdminUser = components["schemas"]["AdminUserOut"];
export type AdminUsersPage = components["schemas"]["AdminUserPage"];
export type AdminUserDetail = components["schemas"]["AdminUserDetail"];
export type AdminUserUpdate = components["schemas"]["AdminUserUpdate"];
export type AdminOverview = components["schemas"]["AdminOverviewOut"];
export type OverviewTopPuzzle = components["schemas"]["OverviewTopPuzzle"];
export type AdminShare = components["schemas"]["AdminShareOut"];
export type IntegrationsStatus = components["schemas"]["IntegrationsStatus"];
export type IntegrationsProbe = components["schemas"]["IntegrationsProbe"];
export type ProbeResult = components["schemas"]["ProbeResult"];

/** Instance-wide aggregates for the admin Overview card: how the instance
 * is doing, never who — counts and top-10s only. */
export async function getAdminOverview(): Promise<AdminOverview> {
  return apiJson<AdminOverview>("/api/v1/admin/overview");
}

/** Accounts page for the admin area (superuser only): one page plus the
 * total under the current filter — a large membership pages instead of
 * arriving all at once. q narrows by email substring. */
export async function listAdminUsers(
  q?: string,
  options?: { limit?: number; offset?: number },
): Promise<AdminUsersPage> {
  const params = new URLSearchParams({ limit: String(options?.limit ?? 50) });
  if (q && q.trim()) params.set("q", q.trim());
  if (options?.offset) params.set("offset", String(options.offset));
  return apiJson<AdminUsersPage>(`/api/v1/admin/users?${params}`);
}

/** One account's drill-down: memberships with roles plus aggregate
 * activity counts. Unknown ids 404 with USER_NOT_FOUND. */
export async function getAdminUser(id: string): Promise<AdminUserDetail> {
  return apiJson<AdminUserDetail>(`/api/v1/admin/users/${id}`);
}

/** Promote or demote an account. Guards: no flipping your own flag, and the
 * last superuser cannot be demoted. */
export async function setAdminFlag(
  id: string,
  isSuperuser: boolean,
): Promise<AdminUser> {
  return updateAccount(id, { is_superuser: isSuperuser });
}

/** Update the mutable account fields — every field optional, only what is
 * sent changes: admin flag, active state, display name. Deactivation
 * revokes the account's sessions; self and last-admin are guarded. */
export async function updateAccount(
  id: string,
  body: AdminUserUpdate,
): Promise<AdminUser> {
  return apiJson<AdminUser>(
    `/api/v1/admin/users/${id}`,
    jsonInit("PATCH", body),
  );
}

/** Set a new password for an account (min 8 chars, same rule as signup).
 * Every live session of the target is revoked — they must log in again. */
export async function resetAccountPassword(
  id: string,
  password: string,
): Promise<AdminUser> {
  return apiJson<AdminUser>(
    `/api/v1/admin/users/${id}/reset-password`,
    jsonInit("POST", { password }),
  );
}

/** Every share link on the instance, live first, newest first. Owner email
 * is null when the creator's account was deleted. */
export async function listAdminShares(): Promise<AdminShare[]> {
  return apiJson<AdminShare[]>("/api/v1/admin/shares");
}

/** Revoke a share link; the public token stops resolving immediately.
 * Idempotent — revoking an already-revoked link is a no-op that returns
 * the row as it stands. */
export async function revokeAdminShare(id: string): Promise<AdminShare> {
  return apiJson<AdminShare>(`/api/v1/admin/shares/${id}`, { method: "DELETE" });
}

/** The passive integration snapshot: provider chain, sidecar, worker,
 * cached enrichment. Read-only, no quota spent. */
export async function getIntegrations(): Promise<IntegrationsStatus> {
  return apiJson<IntegrationsStatus>("/api/v1/admin/integrations");
}

/** Exercise each configured provider once (the serper check spends one
 * search credit; the sidecar check is free). */
export async function probeIntegrations(
  barcode: string,
): Promise<IntegrationsProbe> {
  return apiJson<IntegrationsProbe>(
    "/api/v1/admin/integrations/probe",
    jsonInit("POST", { barcode }),
  );
}
