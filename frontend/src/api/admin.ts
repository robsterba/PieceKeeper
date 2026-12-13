import type { components } from "./schema";
import { apiJson, jsonInit } from "./client";

export type AdminUser = components["schemas"]["AdminUserOut"];
export type IntegrationsStatus = components["schemas"]["IntegrationsStatus"];
export type IntegrationsProbe = components["schemas"]["IntegrationsProbe"];
export type ProbeResult = components["schemas"]["ProbeResult"];

/** Accounts list for the admin area (superuser only). */
export async function listAdminUsers(): Promise<AdminUser[]> {
  return apiJson<AdminUser[]>("/api/v1/admin/users");
}

/** Promote or demote an account. Guards: no flipping your own flag, and the
 * last superuser cannot be demoted. */
export async function setAdminFlag(
  id: string,
  isSuperuser: boolean,
): Promise<AdminUser> {
  return apiJson<AdminUser>(
    `/api/v1/admin/users/${id}`,
    jsonInit("PATCH", { is_superuser: isSuperuser }),
  );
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
