import type { SuggestionsOut } from "../api/collection";

/** Datalist ids shared by the add form and the item page (one instance of
 * each field per page, so fixed ids are safe). */
export const SUGGESTION_IDS = {
  locations: "pk-locations",
  borrowers: "pk-borrowers",
  tags: "pk-tags",
} as const;

/**
 * Native datalists (v0.17): suggestions surface while typing, free text
 * stays allowed — reuse is encouraged, never enforced. Mounted once per
 * page, next to the inputs that reference the ids.
 */
export function SuggestionLists({ suggestions }: { suggestions: SuggestionsOut }) {
  return (
    <>
      <Datalist id={SUGGESTION_IDS.locations} values={suggestions.locations} />
      <Datalist id={SUGGESTION_IDS.borrowers} values={suggestions.borrowers} />
      <Datalist id={SUGGESTION_IDS.tags} values={suggestions.tags} />
    </>
  );
}

function Datalist({ id, values }: { id: string; values: string[] }) {
  return (
    <datalist id={id}>
      {values.map((value) => (
        <option key={value} value={value} />
      ))}
    </datalist>
  );
}
