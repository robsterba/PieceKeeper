import type { components } from "./schema";
import { apiJson, jsonInit } from "./client";

export type MspStatus = components["schemas"]["MspStatusOut"];
export type MspPreview = components["schemas"]["MspPreviewOut"];
export type MspResultRow = components["schemas"]["MspResultRowOut"];
export type MspImportReport = components["schemas"]["MspImportReportOut"];
export type MspImportMode = "casual" | "speed" | "competition";

/** Link status for the caller: masked token, account label, import count. */
export async function getMspStatus(): Promise<MspStatus> {
  return apiJson<MspStatus>("/api/v1/msp");
}

/** Validate a personal access token against MySpeedPuzzling and store it. */
export async function saveMspToken(token: string): Promise<MspStatus> {
  return apiJson<MspStatus>("/api/v1/msp/token", jsonInit("PUT", { token }));
}

/** Unlink the account; imported completions keep their provenance. */
export async function deleteMspToken(): Promise<void> {
  await apiJson<void>("/api/v1/msp/token", { method: "DELETE" });
}

/** The account's results mapped to what an import would do (no writes). */
export async function previewMspResults(workspaceId?: string): Promise<MspPreview> {
  return apiJson<MspPreview>(
    "/api/v1/msp/results/preview",
    jsonInit("POST", { workspace_id: workspaceId ?? null }),
  );
}

/** Import the selected results as completions. */
export async function importMspResults(
  timeIds: string[],
  mode: MspImportMode,
  workspaceId?: string,
): Promise<MspImportReport> {
  return apiJson<MspImportReport>(
    "/api/v1/msp/import",
    jsonInit("POST", {
      time_ids: timeIds,
      mode,
      workspace_id: workspaceId ?? null,
    }),
  );
}
