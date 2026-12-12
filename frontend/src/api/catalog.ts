import type { components } from "./schema";
import { ApiError, apiFetch, apiJson, jsonInit } from "./client";
import { resizeImageFile } from "./photos";

export type LookupOut = components["schemas"]["LookupOut"];
export type PuzzleOut = components["schemas"]["PuzzleOut"];
export type PuzzleCorrectIn = components["schemas"]["PuzzleCorrectIn"];
export type FlagListOut = components["schemas"]["FlagListOut"];
export type DuplicateGroupOut = components["schemas"]["DuplicateGroupOut"];

/** Scan pipeline step 2 (plan §6): resolve a barcode against the catalog. */
export async function lookupBarcode(barcode: string): Promise<LookupOut> {
  const query = new URLSearchParams({ barcode });
  return apiJson<LookupOut>(`/api/v1/catalog/lookup?${query}`);
}

/** Catalog browse/search (v0.2.0 management): a query filters by brand, title,
 * or artist; an empty query lists the most recent entries. */
export async function searchPuzzles(q?: string, limit = 50): Promise<PuzzleOut[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (q?.trim()) params.set("q", q.trim());
  return apiJson<PuzzleOut[]>(`/api/v1/catalog/puzzles?${params}`);
}

/** Scan-to-confirm (plan §6 step 6): verify another puzzler's contribution. */
export async function confirmPuzzle(puzzleId: string): Promise<PuzzleOut> {
  return apiJson<PuzzleOut>(`/api/v1/catalog/puzzles/${puzzleId}/confirm`, {
    method: "POST",
  });
}

/** Correct an unverified entry; a non-contributor's fix also verifies it. */
export async function correctPuzzle(
  puzzleId: string,
  body: PuzzleCorrectIn,
): Promise<PuzzleOut> {
  return apiJson<PuzzleOut>(
    `/api/v1/catalog/puzzles/${puzzleId}`,
    jsonInit("PATCH", body),
  );
}

/** Flag a catalog entry for moderation. */
export async function flagPuzzle(puzzleId: string, reason: string): Promise<void> {
  await apiJson<void>(
    `/api/v1/catalog/puzzles/${puzzleId}/flags`,
    jsonInit("POST", { reason }),
  );
}

/** ---- Superuser moderation tooling ---- */

export async function listFlags(): Promise<FlagListOut[]> {
  return apiJson<FlagListOut[]>("/api/v1/catalog/flags");
}

export async function dismissFlag(flagId: string): Promise<void> {
  await apiJson<void>(`/api/v1/catalog/flags/${flagId}`, { method: "DELETE" });
}

export async function listDuplicates(): Promise<DuplicateGroupOut[]> {
  return apiJson<DuplicateGroupOut[]>("/api/v1/catalog/duplicates");
}

/** Merge the duplicate into the target catalog entry. */
export async function mergePuzzle(duplicateId: string, into: string): Promise<PuzzleOut> {
  return apiJson<PuzzleOut>(
    `/api/v1/catalog/puzzles/${duplicateId}/merge`,
    jsonInit("POST", { into }),
  );
}

/** Upload a box image for a catalog entry (v0.4.0): client-side resize caps
 * the upload like the completion-photo pipeline; the server strips EXIF and
 * re-encodes. Returns the updated entry (image_url already persisted). */
export async function uploadPuzzleImage(puzzleId: string, file: File): Promise<PuzzleOut> {
  const prepared = await resizeImageFile(file);
  const form = new FormData();
  form.append("file", prepared);
  const response = await apiFetch(`/api/v1/catalog/puzzles/${puzzleId}/image`, {
    method: "POST",
    body: form,
  });
  if (!response.ok) {
    let detail = "Could not upload the image";
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body?.detail === "string") detail = body.detail;
    } catch {
      /* keep default */
    }
    throw new ApiError(response.status, detail);
  }
  return (await response.json()) as PuzzleOut;
}

/** v0.10.2: rehost an entry's external image URL into local storage.
 * PuzzleImage calls this lazily on first view — tracking protection
 * (Firefox ETP, uBlock, Safari ITP) blocks third-party image CDNs, and the
 * local media route renders for everyone, share links included. */
export async function mirrorPuzzleImage(puzzleId: string): Promise<PuzzleOut> {
  return apiJson<PuzzleOut>(`/api/v1/catalog/puzzles/${puzzleId}/mirror-image`, {
    method: "POST",
  });
}
