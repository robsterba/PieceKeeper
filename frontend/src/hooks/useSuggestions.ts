import { useEffect, useState } from "react";

import {
  fetchSuggestions,
  type SuggestionsOut,
} from "../api/collection";

let cache: SuggestionsOut | null = null;

/** Test seam: the session cache would otherwise mask fresh backend data
 * between renders. Never needed at runtime. */
export function clearSuggestionsCache(): void {
  cache = null;
}

/**
 * Free-text vocabulary for the form datalists (v0.17): tags, storage
 * locations, and lender names the user (or their household) has used
 * before. Cached for the session — the lists change rarely, so typing in
 * the add form never refetches. Datalists are a bonus, never a blocker:
 * a failed fetch silently yields empty lists.
 */
export function useSuggestions(): SuggestionsOut {
  const [suggestions, setSuggestions] = useState<SuggestionsOut | null>(cache);

  useEffect(() => {
    if (cache) return;
    let alive = true;
    void fetchSuggestions()
      .then((loaded) => {
        cache = loaded;
        if (alive) setSuggestions(loaded);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  return suggestions ?? { tags: [], locations: [], borrowers: [] };
}
