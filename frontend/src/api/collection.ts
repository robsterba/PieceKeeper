import type { components } from "./schema";
import { ApiError, apiFetch, apiJson, jsonInit } from "./client";

export type PuzzleOut = components["schemas"]["PuzzleOut"];
export type CollectionItemOut = components["schemas"]["CollectionItemOut"];
export type CollectionListOut = components["schemas"]["CollectionListOut"];
export type ItemCreate = components["schemas"]["ItemCreate"];
export type ItemUpdate = components["schemas"]["ItemUpdate"];
export type TagOut = components["schemas"]["TagOut"];
export type CompletionCreate = components["schemas"]["CompletionCreate"];
export type CompletionOut = components["schemas"]["CompletionOut"];
export type StatsSummaryOut = components["schemas"]["StatsSummaryOut"];
export type ImportReportOut = components["schemas"]["ImportReportOut"];
export type RatingOut = components["schemas"]["RatingOut"];
export type SuggestionsOut = components["schemas"]["SuggestionsOut"];
export type DuplicateOut = components["schemas"]["DuplicateOut"];
export type DuplicateListOut = components["schemas"]["DuplicateListOut"];
export type PackAddIn = components["schemas"]["PackAddIn"];
export type PackAddOut = components["schemas"]["PackAddOut"];
export type CompletionMode = components["schemas"]["CompletionCreate"]["mode"];

export const ITEM_STATUSES = [
  "unopened",
  "in_progress",
  "completed",
  "lent_out",
  "traded_away",
  "wishlist",
] as const;

export type ItemStatus = (typeof ITEM_STATUSES)[number];

export const STATUS_LABELS: Record<ItemStatus, string> = {
  unopened: "Unopened",
  in_progress: "In progress",
  completed: "Completed",
  lent_out: "Lent out",
  traded_away: "Traded away",
  wishlist: "Wishlist",
};

/** Display labels for completion modes (casual vs competitive tagging). */
export const MODE_LABELS: Record<string, string> = {
  casual: "Casual",
  speed: "Speed",
  competition: "Competition",
};

export interface ListParams {
  q?: string;
  status?: string;
  brand?: string;
  tag?: string;
  min_pieces?: number;
  max_pieces?: number;
  sort?: string;
  limit?: number;
  offset?: number;
  /** v0.24: traded-away items are hidden unless this is true (a status
   * filter naming them overrides the exclusion). */
  include_traded?: boolean;
}

export async function listItems(params: ListParams = {}): Promise<CollectionListOut> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  const query = search.toString();
  return apiJson<CollectionListOut>(`/api/v1/collection/items${query ? `?${query}` : ""}`);
}

export async function getItem(id: string): Promise<CollectionItemOut> {
  return apiJson<CollectionItemOut>(`/api/v1/collection/items/${id}`);
}

/** v0.22 duplicate guard: does the user already hold this puzzle (same
 * brand+title or barcode, any status)? The add form turns a non-empty
 * answer into "open that one / add anyway" instead of a silent second
 * copy. A failed check never blocks the add. */
export async function findDuplicates(
  params: { brand?: string; title?: string; barcode?: string },
): Promise<DuplicateOut[]> {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  const out = await apiJson<DuplicateListOut>(
    `/api/v1/collection/duplicates?${search.toString()}`,
  );
  return out.items;
}

export async function addItem(body: ItemCreate): Promise<CollectionItemOut> {
  return apiJson<CollectionItemOut>("/api/v1/collection/items", jsonInit("POST", body));
}

/** Add a whole multi-puzzle box (v0.23): one catalog row and one item per
 * member, in one transaction — every puzzle then lives its own lifecycle. */
export async function addPack(body: PackAddIn): Promise<CollectionItemOut[]> {
  const out = await apiJson<PackAddOut>(
    "/api/v1/collection/items/pack",
    jsonInit("POST", body),
  );
  return out.items;
}

/** The user's other items from the same multi-puzzle box (v0.23). */
export async function listPackSiblings(
  itemId: string,
): Promise<CollectionItemOut[]> {
  const out = await apiJson<CollectionListOut>(
    `/api/v1/collection/items/${itemId}/siblings`,
  );
  return out.items;
}

export async function updateItem(id: string, body: ItemUpdate): Promise<CollectionItemOut> {
  return apiJson<CollectionItemOut>(`/api/v1/collection/items/${id}`, jsonInit("PATCH", body));
}

/** Set or clear the member's own 1-5 rating (v0.16). Null clears. */
export async function setRating(id: string, rating: number | null): Promise<number | null> {
  const out = await apiJson<RatingOut>(`/api/v1/collection/items/${id}/rating`, jsonInit("PUT", { rating }));
  return out.rating;
}

export async function deleteItem(id: string): Promise<void> {
  await apiJson<void>(`/api/v1/collection/items/${id}`, { method: "DELETE" });
}

export async function listTags(): Promise<TagOut[]> {
  return apiJson<TagOut[]>("/api/v1/collection/tags");
}

/** Free-text vocabulary used before (v0.17 datalists). */
export async function fetchSuggestions(): Promise<SuggestionsOut> {
  return apiJson<SuggestionsOut>("/api/v1/collection/suggestions");
}

/** Download the collection export (CSV or JSON) as a blob and save it. */
export async function downloadExport(format: "csv" | "json"): Promise<void> {
  const response = await apiFetch(`/api/v1/collection/export?format=${format}`);
  if (!response.ok) throw new Error(`Export failed (${response.status})`);
  const disposition = response.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="?([^";]+)"?/);
  const filename = match?.[1] ?? `piecekeeper-collection.${format}`;
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

export async function logCompletion(body: CompletionCreate): Promise<CompletionOut> {
  return apiJson<CompletionOut>("/api/v1/completions", jsonInit("POST", body));
}

export async function listCompletions(itemId?: string): Promise<CompletionOut[]> {
  const query = itemId ? `?item_id=${itemId}` : "";
  return apiJson<CompletionOut[]>(`/api/v1/completions${query}`);
}

export async function deleteCompletion(id: string): Promise<void> {
  await apiJson<void>(`/api/v1/completions/${id}`, { method: "DELETE" });
}

/** Own summary by default; a member's summary when they share stats. */
export async function fetchStatsSummary(userId?: string): Promise<StatsSummaryOut> {
  const query = userId ? `?user_id=${userId}` : "";
  return apiJson<StatsSummaryOut>(`/api/v1/stats/summary${query}`);
}

/** "1h 45m" style display for pause-aware active seconds. */
export function formatDuration(totalSeconds: number): string {
  if (totalSeconds <= 0) return "untimed";
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

/** "out for 3 weeks" style display for a lent-out item (v0.5.0 loans).
 * Days under a week stay in days; anything longer reads in weeks. */
export function loanDurationOut(lentOutAt: string): string {
  const days = Math.max(
    0,
    Math.floor((Date.now() - new Date(lentOutAt).getTime()) / 86_400_000),
  );
  if (days < 7) return `out for ${days} day${days === 1 ? "" : "s"}`;
  const weeks = Math.floor(days / 7);
  return `out for ${weeks} week${weeks === 1 ? "" : "s"}`;
}

/** Import a CSV into the personal workspace (v0.4.0). Row errors come back
 * in the report instead of failing the request; file-level problems (bad
 * encoding, missing columns) reject with an ApiError. */
export async function importCollectionCsv(file: File): Promise<ImportReportOut> {
  const form = new FormData();
  form.append("file", file);
  const response = await apiFetch("/api/v1/collection/import/csv", {
    method: "POST",
    body: form,
  });
  if (!response.ok) {
    let detail = "Could not import the file";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      /* keep default */
    }
    throw new ApiError(response.status, detail);
  }
  return (await response.json()) as ImportReportOut;
}
