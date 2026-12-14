import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { ThemeProvider } from "../src/theme/ThemeContext";
import { AuthProvider } from "../src/auth/AuthContext";
import { ItemDetailPage } from "../src/pages/ItemDetailPage";
import { LogCompletionPage } from "../src/pages/LogCompletionPage";
import type { CollectionItemOut, CompletionOut } from "../src/api/collection";

vi.mock("../src/api/collection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/collection")>()),
  getItem: vi.fn(),
  listCompletions: vi.fn(),
  setRating: vi.fn(),
  logCompletion: vi.fn(),
  deleteItem: vi.fn(),
  updateItem: vi.fn(),
}));

import { getItem, listCompletions, logCompletion, setRating } from "../src/api/collection";

function makeItem(overrides: Partial<CollectionItemOut> = {}): CollectionItemOut {
  return {
    id: "item-1",
    workspace_id: "ws-1",
    status: "completed",
    storage_location: null,
    missing_pieces: 0,
    your_rating: null,
    borrower: null,
    lent_out_at: null,
    notes: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    tags: [],
    completions_count: 1,
    household: [],
    puzzle: {
      id: "puzzle-1",
      barcode: null,
      brand: "Ravensburger",
      title: "Blossom Bounty",
      piece_count: 1000,
      artist: null,
      dimensions: null,
      image_url: null,
      source: "user",
      verified: false,
      verified_at: null,
      verified_by_user_id: null,
      workspace_id: null,
    },
    ...overrides,
  };
}

function makeCompletion(overrides: Partial<CompletionOut> = {}): CompletionOut {
  return {
    id: "completion-1",
    item_id: "item-1",
    user_id: "u1",
    user_display_name: "Puzzler",
    finished_at: "2026-12-01",
    active_seconds: 3600,
    mode: "casual",
    group_size: 1,
    notes: null,
    created_at: "2026-12-01T10:00:00Z",
    piece_count: 1000,
    pieces_per_minute: 16.67,
    ...overrides,
  };
}

function signIn() {
  window.localStorage.setItem(
    "piecekeeper-user",
    JSON.stringify({
      id: "u1",
      email: "puzzler@example.com",
      is_active: true,
      is_superuser: false,
      is_verified: false,
      created_at: "2026-12-01T00:00:00Z",
    }),
  );
  window.localStorage.setItem(
    "piecekeeper-auth",
    JSON.stringify({ access_token: "t", refresh_token: "r" }),
  );
}

function renderAt(path: string, element: React.ReactNode) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/items/:id" element={element} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getItem).mockReset();
  vi.mocked(listCompletions).mockReset().mockResolvedValue([]);
  vi.mocked(setRating).mockReset();
  vi.mocked(logCompletion).mockReset();
  signIn();
});

describe("ItemDetailPage personal rating (v0.16)", () => {
  it("shows your own rating and rates through the star picker", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem({ your_rating: 2 }));
    renderAt("/items/item-1", <ItemDetailPage />);

    const picker = await screen.findByRole("group", { name: /your rating/i });
    const stars = screen.getAllByRole("button", { name: /of 5/i });
    expect(stars).toHaveLength(5);
    // Two stars filled at load.
    expect(stars[0].className).toContain("star-filled");
    expect(stars[1].className).toContain("star-filled");
    expect(stars[2].className).not.toContain("star-filled");

    await userEvent.click(screen.getByRole("button", { name: "4 of 5" }));
    await waitFor(() => expect(setRating).toHaveBeenCalledWith("item-1", 4));
    // Optimistic fill without waiting for a refetch.
    expect(screen.getAllByRole("button", { name: /of 5/i })[3].className).toContain("star-filled");
    expect(picker).toBeVisible();
  });

  it("clears the rating on demand and rolls back on failure", async () => {
    const { ApiError } = await import("../src/api/client");
    vi.mocked(getItem).mockResolvedValue(makeItem({ your_rating: 3 }));
    vi.mocked(setRating).mockRejectedValue(new ApiError(500, "backend down"));
    renderAt("/items/item-1", <ItemDetailPage />);

    await userEvent.click(await screen.findByRole("button", { name: /clear/i }));
    await waitFor(() => expect(setRating).toHaveBeenCalledWith("item-1", null));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("backend down"),
    );
    // The optimistic clear rolled back to the stored rating.
    const stars = screen.getAllByRole("button", { name: /of 5/i });
    expect(stars[2].className).toContain("star-filled");
    expect(stars[3].className).not.toContain("star-filled");
  });
});

describe("LogCompletionPage rating capture (v0.16)", () => {
  it("sends the chosen rating with the completion", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAt("/items/item-1", <LogCompletionPage />);

    await userEvent.selectOptions(
      await screen.findByLabelText(/how much did you enjoy it\?/i),
      "5",
    );
    await userEvent.click(screen.getByRole("button", { name: /log completion/i }));

    await waitFor(() =>
      expect(logCompletion).toHaveBeenCalledWith(expect.objectContaining({ rating: 5 })),
    );
  });

  it("omits the rating when left on skip", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAt("/items/item-1", <LogCompletionPage />);

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));
    await waitFor(() => expect(logCompletion).toHaveBeenCalled());
    expect(vi.mocked(logCompletion).mock.calls[0][0]).not.toHaveProperty("rating");
  });
});
