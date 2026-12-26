import { useState, type FormEvent } from "react";

import { ApiError } from "../api/client";
import { updateItem, type CollectionItemOut } from "../api/collection";
import { useSuggestions } from "../hooks/useSuggestions";
import { setReshelvePromptEnabled } from "../prefs";

/** "Where does it live now?" (v0.21): the moment a solve is logged, the
 * puzzle is going back on a shelf — catch that moment with one tap instead
 * of a trip through edit. Chips are the locations the household already
 * uses (reusing shelf names instead of forking near-duplicates, like the
 * form datalists); the input covers new ones. Skip keeps the stored
 * location as-is; the checkbox retires the prompt for good. */
export function ReshelvePrompt({
  item,
  onDone,
}: {
  item: CollectionItemOut;
  onDone: () => void;
}) {
  const { locations } = useSuggestions();
  const [value, setValue] = useState(item.storage_location ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await updateItem(item.id, {
        storage_location: value.trim() ? value.trim() : null,
      });
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not save the location");
      setSaving(false);
    }
  }

  return (
    <form className="reshelve" data-testid="reshelve-prompt" onSubmit={save}>
      <p className="reshelve-line">
        Where does <strong>{item.puzzle.title}</strong> live now?
      </p>
      {locations.length > 0 ? (
        <div className="reshelve-chips" role="group" aria-label="Known locations">
          {locations.slice(0, 6).map((location) => (
            <button
              key={location}
              type="button"
              className={`chip reshelve-chip${value === location ? " selected" : ""}`}
              aria-pressed={value === location}
              onClick={() => setValue(location)}
            >
              {location}
            </button>
          ))}
        </div>
      ) : null}
      <input
        list="reshelve-locations"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder="Shelf, cabinet, closet…"
        aria-label="Storage location"
        data-testid="reshelve-input"
        maxLength={200}
      />
      <datalist id="reshelve-locations">
        {locations.map((location) => (
          <option key={location} value={location} />
        ))}
      </datalist>
      <div className="reshelve-actions">
        <button type="submit" className="btn" disabled={saving}>
          Save location
        </button>
        <button type="button" className="btn btn-secondary" onClick={onDone}>
          Skip
        </button>
      </div>
      <label className="choice-row muted">
        <input
          type="checkbox"
          onChange={(event) => {
            if (event.target.checked) {
              setReshelvePromptEnabled(false);
              onDone();
            }
          }}
        />
        Don't ask after completions
      </label>
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
