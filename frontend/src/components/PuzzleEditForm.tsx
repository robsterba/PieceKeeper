import { useRef, useState } from "react";

import { ApiError } from "../api/client";
import {
  correctPuzzle,
  uploadPuzzleImage,
  type PuzzleCorrectIn,
  type PuzzleOut,
} from "../api/catalog";
import { PuzzleImage } from "./PuzzleImage";

/** Catalog entry edit form (v0.2.0 management). Full-state semantics: every
 * field is sent on save, so clearing a field clears it on the entry. Barcode
 * is deliberately absent — identity is a merge concern, not an edit.
 * v0.4.0 adds an image upload: it persists server-side on pick (same rights
 * as corrections) and the field/preview track the updated entry.
 * Callers decide edit rights; the form itself only renders and saves. */
export function PuzzleEditForm({
  puzzle,
  onSaved,
}: {
  puzzle: PuzzleOut;
  onSaved: (puzzle: PuzzleOut) => void;
}) {
  const [brand, setBrand] = useState(puzzle.brand);
  const [title, setTitle] = useState(puzzle.title);
  const [pieceCount, setPieceCount] = useState(String(puzzle.piece_count));
  const [artist, setArtist] = useState(puzzle.artist ?? "");
  const [dimensions, setDimensions] = useState(puzzle.dimensions ?? "");
  const [imageUrl, setImageUrl] = useState(puzzle.image_url ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // v0.4.0: upload persists the image server-side immediately (same rights
  // as corrections); the field and preview reflect the updated entry.
  async function onPickImage(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    try {
      const updated = await uploadPuzzleImage(puzzle.id, file);
      setImageUrl(updated.image_url ?? "");
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not upload the image");
    } finally {
      setUploading(false);
      event.target.value = ""; // allow re-picking the same file
    }
  }

  async function onSave() {
    setSaving(true);
    setError(null);
    const body: PuzzleCorrectIn = {
      brand: brand.trim(),
      title: title.trim(),
      piece_count: Number(pieceCount),
      artist: artist.trim() || null,
      dimensions: dimensions.trim() || null,
      image_url: imageUrl.trim() || null,
    };
    try {
      onSaved(await correctPuzzle(puzzle.id, body));
    } catch (err) {
      setError(err instanceof ApiError ? err.detail : "Could not save the entry");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="form-stack">
      <label>
        Brand *
        <input value={brand} onChange={(e) => setBrand(e.target.value)} />
      </label>
      <label>
        Title *
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label>
        Pieces *
        <input
          type="number"
          min={1}
          value={pieceCount}
          onChange={(e) => setPieceCount(e.target.value)}
        />
      </label>
      <label>
        Artist
        <input value={artist} onChange={(e) => setArtist(e.target.value)} />
      </label>
      <label>
        Finished size
        <input value={dimensions} onChange={(e) => setDimensions(e.target.value)} />
      </label>
      <label>
        Image URL
        <input value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} />
      </label>
      <div className="form-row">
        <button
          type="button"
          className="btn btn-secondary btn-small"
          onClick={() => fileRef.current?.click()}
          disabled={uploading || saving}
        >
          {uploading ? "Uploading…" : "Upload image"}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => void onPickImage(e)}
        />
        <div className="image-edit-preview">
          <PuzzleImage
            puzzle={{ ...puzzle, image_url: imageUrl.trim() || null }}
            lazyMirror={false}
          />
        </div>
      </div>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <div>
        <button type="button" className="btn" onClick={() => void onSave()} disabled={saving}>
          {saving ? "Saving…" : "Save catalog entry"}
        </button>
      </div>
    </div>
  );
}
