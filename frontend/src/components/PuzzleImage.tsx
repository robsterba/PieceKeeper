import { useEffect, useState } from "react";

import { mirrorPuzzleImage, type PuzzleOut } from "../api/catalog";

/** Box-image block for collection cards (v0.3.0 views): fixed 4:3 frame so
 * rows stay even, object-fit cover so box art crops cleanly, lazy + async
 * decode, and a muted placeholder when the entry has no image or the URL
 * fails to load.
 *
 * v0.10.2: external image URLs (entries added by URL keep the store's CDN
 * link) are mirrored into local storage on first view and the src swaps to
 * the same-origin result — tracking protection (Firefox ETP, uBlock, Safari
 * ITP) blocks third-party CDNs for many users. Best effort: any failure
 * keeps rendering whatever image_url holds. Form previews pass
 * lazyMirror={false} so typing a URL never triggers writes. */
/** One mirror attempt per puzzle per page load. A failed mirror (dead CDN
 * link, hotlink protection) used to retry on every mount — every view of
 * the puzzle fired another doomed fetch and a 422 in the api log. The memo
 * lives in module state, so a reload (or a redeploy with fixed fetch
 * headers) retries; nothing is persisted. */
const failedMirrors = new Set<string>();

export function PuzzleImage({
  puzzle,
  lazyMirror = true,
}: {
  puzzle: PuzzleOut;
  lazyMirror?: boolean;
}) {
  const [broken, setBroken] = useState(false);
  const [mirrored, setMirrored] = useState<string | null>(null);
  const external = !!puzzle.image_url?.startsWith("http");

  useEffect(() => {
    if (!lazyMirror || !external || failedMirrors.has(puzzle.id)) return;
    let cancelled = false;
    mirrorPuzzleImage(puzzle.id)
      .then((updated) => {
        if (!cancelled && updated.image_url) {
          setMirrored(updated.image_url);
          setBroken(false); // the swap re-attempts after a broken external src
        }
      })
      .catch(() => {
        failedMirrors.add(puzzle.id);
      });
    return () => {
      cancelled = true;
    };
  }, [lazyMirror, external, puzzle.id]);

  const url = mirrored ?? puzzle.image_url;
  return (
    <div className="item-card-image">
      {url && !broken ? (
        <img
          src={url}
          alt={`${puzzle.brand} ${puzzle.title}`}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
        />
      ) : (
        <span className="muted">No image</span>
      )}
    </div>
  );
}
