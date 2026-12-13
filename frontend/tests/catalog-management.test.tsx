import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { ThemeProvider } from "../src/theme/ThemeContext";
import { AuthProvider } from "../src/auth/AuthContext";
import { ItemDetailPage } from "../src/pages/ItemDetailPage";
import { ModerationPanel } from "../src/components/ModerationPanel";
import { PuzzleEditForm } from "../src/components/PuzzleEditForm";
import { ApiError } from "../src/api/client";
import type { CollectionItemOut } from "../src/api/collection";
import type { PuzzleOut } from "../src/api/catalog";

vi.mock("../src/api/collection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/collection")>()),
  getItem: vi.fn(),
  listCompletions: vi.fn(),
  updateItem: vi.fn(),
}));

vi.mock("../src/api/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/catalog")>()),
  confirmPuzzle: vi.fn(),
  correctPuzzle: vi.fn(),
  searchPuzzles: vi.fn(),
  uploadPuzzleImage: vi.fn(),
  listFlags: vi.fn(),
  listDuplicates: vi.fn(),
  mergePuzzle: vi.fn(),
}));

vi.mock("../src/api/photos", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/photos")>()),
  listPhotos: vi.fn(),
  uploadPhoto: vi.fn(),
}));

import { getItem, listCompletions, updateItem } from "../src/api/collection";
import {
  confirmPuzzle,
  correctPuzzle,
  listDuplicates,
  listFlags,
  searchPuzzles,
  uploadPuzzleImage,
} from "../src/api/catalog";
import { listPhotos } from "../src/api/photos";

function makePuzzle(overrides: Partial<PuzzleOut> = {}): PuzzleOut {
  return {
    id: "puzzle-1",
    barcode: "4001234567890",
    brand: "Ravensburger",
    title: "Blossom Bounty",
    piece_count: 1000,
    artist: "Maria Berg",
    dimensions: "70 x 50 cm",
    image_url: null,
    source: "user",
    verified: false,
    verified_at: null,
    verified_by_user_id: null,
    workspace_id: null,
    ...overrides,
  };
}

function makeItem(puzzle: PuzzleOut): CollectionItemOut {
  return {
    id: "item-1",
    puzzle,
    status: "in_collection",
    borrower: null,
    completions_count: 0,
    household: [],
    created_at: "2025-12-01T10:00:00Z",
    updated_at: "2025-12-01T10:00:00Z",
    difficulty_rating: null,
    lent_out_at: null,
    missing_pieces: 0,
    notes: null,
    storage_location: null,
    tags: [],
    workspace_id: "ws-1",
  };
}

function signIn(isSuperuser: boolean) {
  window.localStorage.setItem(
    "piecekeeper-user",
    JSON.stringify({
      id: "u1",
      email: "puzzler@example.com",
      is_active: true,
      is_superuser: isSuperuser,
      is_verified: false,
      created_at: "2026-12-01T00:00:00Z",
    }),
  );
  window.localStorage.setItem(
    "piecekeeper-auth",
    JSON.stringify({ access_token: "t", refresh_token: "r" }),
  );
}

function renderDetail() {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={["/items/item-1"]}>
          <Routes>
            <Route path="/items/:id" element={<ItemDetailPage />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

function renderPanel() {
  return render(
    <ThemeProvider>
      <ModerationPanel />
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getItem).mockReset();
  vi.mocked(listCompletions).mockReset().mockResolvedValue([]);
  vi.mocked(confirmPuzzle).mockReset();
  vi.mocked(correctPuzzle).mockReset();
  vi.mocked(searchPuzzles).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(uploadPuzzleImage).mockReset();
  vi.mocked(listFlags).mockReset().mockResolvedValue([]);
  vi.mocked(listDuplicates).mockReset().mockResolvedValue([]);
  vi.mocked(listPhotos).mockReset().mockResolvedValue([]);
});

describe("PuzzleEditForm", () => {
  it("sends the full edited state and clears emptied fields", async () => {
    const saved: PuzzleOut[] = [];
    vi.mocked(correctPuzzle).mockResolvedValue(
      makePuzzle({ id: "puzzle-1", brand: "Educa", piece_count: 500, artist: null }),
    );
    render(
      <ThemeProvider>
        <PuzzleEditForm puzzle={makePuzzle()} onSaved={(p) => saved.push(p)} />
      </ThemeProvider>,
    );

    await userEvent.clear(screen.getByLabelText(/Brand/));
    await userEvent.type(screen.getByLabelText(/Brand/), "Educa");
    await userEvent.clear(screen.getByLabelText(/Pieces/));
    await userEvent.type(screen.getByLabelText(/Pieces/), "500");
    await userEvent.clear(screen.getByLabelText(/Artist/));
    await userEvent.click(screen.getByRole("button", { name: "Save catalog entry" }));

    await waitFor(() => expect(correctPuzzle).toHaveBeenCalledTimes(1));
    expect(correctPuzzle).toHaveBeenCalledWith("puzzle-1", {
      brand: "Educa",
      title: "Blossom Bounty",
      piece_count: 500,
      artist: null,
      dimensions: "70 x 50 cm",
      image_url: null,
    });
    expect(saved[0]?.piece_count).toBe(500);
  });

  it("shows the API error detail when saving fails", async () => {
    vi.mocked(correctPuzzle).mockRejectedValue(
      new ApiError(409, "Verified entries are locked"),
    );
    render(
      <ThemeProvider>
        <PuzzleEditForm puzzle={makePuzzle()} onSaved={() => undefined} />
      </ThemeProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Save catalog entry" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Verified entries are locked",
    );
  });

  it("uploads a picked image and tracks the persisted URL", async () => {
    const file = new File(["image-bytes"], "box.png", { type: "image/png" });
    const uploaded = makePuzzle({
      id: "puzzle-1",
      image_url: "/api/v1/media/catalog/puzzle-1",
    });
    vi.mocked(uploadPuzzleImage).mockResolvedValue(uploaded);
    render(
      <ThemeProvider>
        <PuzzleEditForm puzzle={makePuzzle()} onSaved={() => undefined} />
      </ThemeProvider>,
    );

    const input = document.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    fireEvent.change(input as HTMLInputElement, { target: { files: [file] } });

    await waitFor(() =>
      expect(uploadPuzzleImage).toHaveBeenCalledWith("puzzle-1", file),
    );
    expect(screen.getByLabelText(/Image URL/)).toHaveValue(
      "/api/v1/media/catalog/puzzle-1",
    );
    // The preview reflects the uploaded image.
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "/api/v1/media/catalog/puzzle-1",
    );
  });

  it("shows upload failures without losing the form", async () => {
    const file = new File(["junk"], "box.txt", { type: "text/plain" });
    vi.mocked(uploadPuzzleImage).mockRejectedValue(
      new ApiError(409, "Puzzle is already verified; flag it for moderation instead"),
    );
    render(
      <ThemeProvider>
        <PuzzleEditForm puzzle={makePuzzle()} onSaved={() => undefined} />
      </ThemeProvider>,
    );

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Puzzle is already verified",
    );
    expect(screen.getByLabelText(/Brand/)).toHaveValue("Ravensburger");
  });
});

describe("ItemDetailPage catalog entry card", () => {
  it("locks a verified entry for regular users", async () => {
    signIn(false);
    vi.mocked(getItem).mockResolvedValue(
      makeItem(
        makePuzzle({
          verified: true,
          verified_at: "2025-12-01T10:00:00Z",
          verified_by_user_id: "user-2",
        }),
      ),
    );

    renderDetail();

    expect(await screen.findByText(/Details are locked/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit catalog details" })).toBeNull();
    expect(screen.getByText(/Verified community entry/)).toBeVisible();
  });

  it("lets a superuser fix a verified entry and reloads the item", async () => {
    signIn(true);
    const original = makePuzzle({
      verified: true,
      verified_at: "2025-12-01T10:00:00Z",
      verified_by_user_id: "user-2",
    });
    const updated = makePuzzle({
      verified: true,
      verified_at: "2025-12-01T10:00:00Z",
      verified_by_user_id: "user-2",
      piece_count: 1500,
    });
    vi.mocked(getItem).mockResolvedValueOnce(makeItem(original)).mockResolvedValue(makeItem(updated));
    vi.mocked(correctPuzzle).mockResolvedValue(updated);

    renderDetail();

    expect(await screen.findByRole("button", { name: "Edit catalog details" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Edit catalog details" }));

    await userEvent.clear(screen.getByLabelText(/Pieces/));
    await userEvent.type(screen.getByLabelText(/Pieces/), "1500");
    await userEvent.click(screen.getByRole("button", { name: "Save catalog entry" }));

    expect(await screen.findByText("1,500")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save catalog entry" })).toBeNull();
    expect(getItem).toHaveBeenCalledTimes(2);
  });

  it("offers an edit form for the owner of an unverified entry", async () => {
    signIn(false);
    vi.mocked(getItem).mockResolvedValue(makeItem(makePuzzle({ verified: false })));
    vi.mocked(correctPuzzle).mockResolvedValue(makePuzzle({ piece_count: 500 }));

    renderDetail();

    expect(await screen.findByRole("button", { name: "Edit catalog details" })).toBeVisible();
    expect(screen.getByText(/Unverified entry/)).toBeVisible();
    expect(screen.queryByText(/Details are locked/)).toBeNull();
  });

  it("lets a superuser verify an unverified entry in place", async () => {
    signIn(true);
    const verified = makePuzzle({
      verified: true,
      verified_at: "2025-12-02T10:00:00Z",
      verified_by_user_id: "u1",
    });
    vi.mocked(getItem)
      .mockResolvedValueOnce(makeItem(makePuzzle({ verified: false })))
      .mockResolvedValue(makeItem(verified));
    vi.mocked(confirmPuzzle).mockResolvedValue(verified);

    renderDetail();

    expect(await screen.findByText(/Unverified entry/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Verify catalog entry" }));

    await waitFor(() => expect(confirmPuzzle).toHaveBeenCalledWith("puzzle-1"));
    expect(await screen.findByText(/Verified community entry/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Verify catalog entry" })).toBeNull();
    expect(getItem).toHaveBeenCalledTimes(2);
  });

  it("keeps the verify button away from regular users", async () => {
    signIn(false);
    vi.mocked(getItem).mockResolvedValue(makeItem(makePuzzle({ verified: false })));

    renderDetail();

    expect(await screen.findByRole("button", { name: "Edit catalog details" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Verify catalog entry" })).toBeNull();
  });

  it("shows no verify button on an already verified entry", async () => {
    signIn(true);
    vi.mocked(getItem).mockResolvedValue(
      makeItem(
        makePuzzle({
          verified: true,
          verified_at: "2025-12-01T10:00:00Z",
          verified_by_user_id: "user-2",
        }),
      ),
    );

    renderDetail();

    expect(await screen.findByRole("button", { name: "Edit catalog details" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Verify catalog entry" })).toBeNull();
  });

  it("surfaces the API error when verifying fails", async () => {
    signIn(true);
    vi.mocked(getItem).mockResolvedValue(makeItem(makePuzzle({ verified: false })));
    vi.mocked(confirmPuzzle).mockRejectedValue(
      new ApiError(409, "Puzzle is already verified"),
    );

    renderDetail();

    expect(await screen.findByRole("button", { name: "Verify catalog entry" })).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Verify catalog entry" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Puzzle is already verified");
  });
});

describe("ItemDetailPage storage location", () => {
  it("sits next to the status control and saves on demand", async () => {
    signIn(false);
    const item = makeItem(makePuzzle({ verified: false }));
    vi.mocked(getItem).mockResolvedValue(item);
    vi.mocked(updateItem).mockResolvedValue({ ...item, storage_location: "Shelf 3" });

    renderDetail();

    const storage = await screen.findByLabelText("Stored at");
    expect(storage).toHaveValue("");
    expect(screen.getByRole("button", { name: "Save location" })).toBeDisabled();

    await userEvent.type(storage, "Shelf 3");
    expect(screen.getByRole("button", { name: "Save location" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Save location" }));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", { storage_location: "Shelf 3" }),
    );
    expect(screen.getByLabelText("Stored at")).toHaveValue("Shelf 3");
  });

  it("clears the location when the field is emptied", async () => {
    signIn(false);
    const item = { ...makeItem(makePuzzle({ verified: false })), storage_location: "Shelf 2" };
    vi.mocked(getItem).mockResolvedValue(item);
    vi.mocked(updateItem).mockResolvedValue({ ...item, storage_location: null });

    renderDetail();

    const storage = await screen.findByLabelText("Stored at");
    expect(storage).toHaveValue("Shelf 2");
    await userEvent.clear(storage);
    await userEvent.click(screen.getByRole("button", { name: "Save location" }));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", { storage_location: null }),
    );
    expect(screen.getByLabelText("Stored at")).toHaveValue("");
  });
});

describe("ModerationPanel catalog entries", () => {
  it("lists entries, searches while typing, and edits inline", async () => {
    const entry = makePuzzle({
      id: "p-entry",
      brand: "Educa",
      title: "Mouse Bookshop",
      piece_count: 500,
      barcode: "841234567890",
    });
    const updated = makePuzzle({
      id: "p-entry",
      brand: "Educa",
      title: "Mouse Bookshop",
      piece_count: 1000,
      barcode: "841234567890",
    });
    vi.mocked(searchPuzzles).mockResolvedValue({ items: [entry], total: 1 });
    vi.mocked(correctPuzzle).mockResolvedValue(updated);

    renderPanel();

    expect(await screen.findByText(/Mouse Bookshop/)).toBeVisible();
    const row = screen.getByText(/Mouse Bookshop/).closest("li") as HTMLElement;
    expect(within(row).getByText(/Unverified/)).toBeVisible();
    expect(within(row).getByText(/841234567890/)).toBeVisible();

    await userEvent.type(screen.getByLabelText("Search catalog entries"), "mous");
    await waitFor(() =>
      expect(searchPuzzles).toHaveBeenLastCalledWith("mous", {
        limit: 50,
        offset: 0,
        verified: false,
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.clear(screen.getByLabelText(/Pieces/));
    await userEvent.type(screen.getByLabelText(/Pieces/), "1000");
    await userEvent.click(screen.getByRole("button", { name: "Save catalog entry" }));

    await waitFor(() => expect(correctPuzzle).toHaveBeenCalledWith("p-entry", {
      brand: "Educa",
      title: "Mouse Bookshop",
      piece_count: 1000,
      artist: "Maria Berg",
      dimensions: "70 x 50 cm",
      image_url: null,
    }));
    expect(await screen.findByText(/1,000 pieces/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save catalog entry" })).toBeNull();
  });

  it("shows the empty state when the catalog search finds nothing", async () => {
    vi.mocked(searchPuzzles).mockResolvedValue({ items: [], total: 0 });

    renderPanel();

    // The default is the unverified queue, so an empty browse is a clear
    // queue (v0.11.0); a search miss inside it says so instead.
    expect(
      await screen.findByText(/No unverified entries — the triage queue is clear/),
    ).toBeVisible();

    await userEvent.type(screen.getByLabelText("Search catalog entries"), "zzz");
    expect(await screen.findByText(/No unverified entries match/)).toBeVisible();
  });
});
