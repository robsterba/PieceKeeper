import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { StatusBadge } from "../src/components/StatusBadge";
import { ItemCard } from "../src/components/ItemCard";
import { CollectionPage, parsePiecesFilter } from "../src/pages/CollectionPage";
import { AddItemPage } from "../src/pages/AddItemPage";
import { ItemDetailPage } from "../src/pages/ItemDetailPage";
import { LogCompletionPage } from "../src/pages/LogCompletionPage";
import { StatsPage } from "../src/pages/StatsPage";
import { clearSuggestionsCache } from "../src/hooks/useSuggestions";
import {
  formatDuration,
  type CollectionItemOut,
  type CompletionOut,
} from "../src/api/collection";
import { ApiError } from "../src/api/client";

vi.mock("../src/api/collection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/collection")>();
  return {
    ...actual,
    listItems: vi.fn(),
    addItem: vi.fn(),
    addPack: vi.fn(),
    listPackSiblings: vi.fn(),
    fetchStatsSummary: vi.fn(),
    downloadExport: vi.fn(),
    getItem: vi.fn(),
    listCompletions: vi.fn(),
    logCompletion: vi.fn(),
    fetchSuggestions: vi.fn(),
    updateItem: vi.fn(),
    findDuplicates: vi.fn(),
  };
});

vi.mock("../src/api/catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/catalog")>();
  return {
    ...actual,
    uploadPuzzleImage: vi.fn(),
    getPackByBarcode: vi.fn(),
  };
});

vi.mock("../src/api/photos", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/photos")>();
  return {
    ...actual,
    listPhotos: vi.fn(),
  };
});

import {
  addItem,
  addPack,
  fetchStatsSummary,
  fetchSuggestions,
  findDuplicates,
  getItem,
  listCompletions,
  listItems,
  listPackSiblings,
  logCompletion,
  updateItem,
} from "../src/api/collection";
import { getPackByBarcode, uploadPuzzleImage } from "../src/api/catalog";
import { listPhotos } from "../src/api/photos";

function makeItem(
  overrides: Partial<CollectionItemOut> = {},
  puzzle: Partial<CollectionItemOut["puzzle"]> = {},
): CollectionItemOut {
  return {
    id: "item-1",
    workspace_id: "ws-1",
    status: "unopened",
    storage_location: null,
    missing_pieces: 0,
    your_rating: null,
    borrower: null,
    lent_out_at: null,
    notes: null,
    created_at: "2025-12-01T10:00:00Z",
    updated_at: "2025-12-01T10:00:00Z",
    tags: [],
    completions_count: 0,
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
      ...puzzle,
    },
    ...overrides,
  };
}

function renderPage(page: React.ReactElement) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter>{page}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  // The suggestion datalists fetch once per session; default to an empty
  // vocabulary unless a test says otherwise.
  vi.mocked(fetchSuggestions).mockResolvedValue({ tags: [], locations: [], borrowers: [] });
  vi.mocked(uploadPuzzleImage).mockReset();
  vi.mocked(getPackByBarcode).mockReset().mockResolvedValue([]);
  vi.mocked(listPhotos).mockReset().mockResolvedValue([]);
  vi.mocked(listCompletions).mockReset().mockResolvedValue([]);
  vi.mocked(listPackSiblings).mockReset().mockResolvedValue([]);
  // The duplicate guard defaults to "no matches"; specific tests say otherwise.
  vi.mocked(findDuplicates).mockReset().mockResolvedValue([]);
});

describe("formatDuration", () => {
  it("formats hours and minutes", () => {
    expect(formatDuration(3600)).toBe("1h");
    expect(formatDuration(6300)).toBe("1h 45m");
    expect(formatDuration(1500)).toBe("25m");
    expect(formatDuration(0)).toBe("untimed");
  });
});

describe("parsePiecesFilter (v0.18)", () => {
  it("reads a bare number as that exact size", () => {
    expect(parsePiecesFilter("1000")).toEqual({ min: 1000, max: 1000 });
  });

  it("reads ranges, floors, and ceilings with tolerant spacing", () => {
    expect(parsePiecesFilter("500-2000")).toEqual({ min: 500, max: 2000 });
    expect(parsePiecesFilter("500 – 2000")).toEqual({ min: 500, max: 2000 });
    expect(parsePiecesFilter("1500+")).toEqual({ min: 1500 });
    expect(parsePiecesFilter("1000-")).toEqual({ min: 1000 });
    expect(parsePiecesFilter("<500")).toEqual({ max: 500 });
    expect(parsePiecesFilter("≤ 500")).toEqual({ max: 500 });
  });

  it("applies no bound to empty or unrecognized input", () => {
    expect(parsePiecesFilter("")).toEqual({});
    expect(parsePiecesFilter("between five and ten")).toEqual({});
  });
});

describe("StatusBadge", () => {
  it("renders the friendly label for every status", () => {
    for (const [status, label] of [
      ["unopened", "Unopened"],
      ["in_progress", "In progress"],
      ["completed", "Completed"],
      ["lent_out", "Lent out"],
      ["traded_away", "Traded away"],
      ["wishlist", "Wishlist"],
    ] as const) {
      const { unmount } = render(<StatusBadge status={status} />);
      expect(screen.getByText(label)).toBeInTheDocument();
      unmount();
    }
  });
});

describe("ItemCard", () => {
  it("shows title, brand, piece count, and the status stripe class", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard item={makeItem()} />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByText("Blossom Bounty")).toBeVisible();
    expect(screen.getByText("Ravensburger")).toBeVisible();
    expect(screen.getByText("1,000 pieces")).toBeVisible();
    expect(screen.getByText("Unopened")).toBeVisible();
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute("href", "/items/item-1");
    expect(link.className).toContain("item-card-unopened");
  });

  it("shows the borrower and solve count when present", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard
          item={makeItem({ status: "lent_out", borrower: "Sam", completions_count: 2 })}
        />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByText("Lent to Sam")).toBeVisible();
    expect(screen.getByText("Solved 2 times")).toBeVisible();
  });
});

describe("CollectionPage", () => {
  it("renders items from the API", async () => {
    vi.mocked(listItems).mockImplementation(async (params) =>
      params && params.status === "lent_out"
        ? { items: [], total: 0 } // the loans summary has its own query
        : {
            items: [
              makeItem(),
              makeItem(
                { id: "item-2", status: "completed", completions_count: 1 },
                { id: "puzzle-2", title: "Winter Scene" },
              ),
            ],
            total: 2,
          },
    );
    renderPage(<CollectionPage />);
    expect(await screen.findByText("Blossom Bounty")).toBeVisible();
    expect(screen.getByText("Winter Scene")).toBeVisible();
    // The badge, not the filter dropdown option.
    expect(screen.getByText("Completed", { selector: ".badge" })).toBeVisible();
    // The v0.21 default page size; the per-page choice persists per device.
    expect(listItems).toHaveBeenCalledWith(expect.objectContaining({ limit: 48 }));
  });

  it("shows the empty state with a call to action", async () => {
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    renderPage(<CollectionPage />);
    expect(await screen.findByText(/Your collection is empty/i)).toBeVisible();
    // Both the header and the empty state offer "Add puzzle".
    expect(screen.getAllByRole("link", { name: /add puzzle/i }).length).toBeGreaterThanOrEqual(2);
  });

  it("passes piece-count bounds to the API from the consolidated sheet", async () => {
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();
    renderPage(<CollectionPage />);
    // The sheet starts collapsed; the toggle shows how to reach the field.
    expect(screen.queryByLabelText("Pieces")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /filters/i }));
    await user.type(screen.getByLabelText("Pieces"), "500-1000");
    await waitFor(() => {
      expect(listItems).toHaveBeenLastCalledWith(
        expect.objectContaining({ min_pieces: 500, max_pieces: 1000 }),
      );
    });
  });

  it("hides traded-away history until the sheet toggle asks for it (v0.24)", async () => {
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();
    renderPage(<CollectionPage />);
    await screen.findByText(/your collection is empty/i);
    // The default list reads as the shelf: the backend only returns
    // traded-away items when the page asks for the history.
    expect(listItems).toHaveBeenCalledWith(expect.objectContaining({ include_traded: false }));

    await user.click(screen.getByRole("button", { name: /filters/i }));
    await user.click(screen.getByLabelText("Show traded away"));
    await waitFor(() => {
      expect(listItems).toHaveBeenLastCalledWith(
        expect.objectContaining({ include_traded: true }),
      );
    });
    expect(window.localStorage.getItem("piecekeeper-collection-show-traded")).toBe("true");
  });

  it("offers the traded-away history from the empty state too", async () => {
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();
    renderPage(<CollectionPage />);
    await screen.findByText(/your collection is empty/i);
    await user.click(screen.getByTestId("empty-show-traded"));
    await waitFor(() => {
      expect(listItems).toHaveBeenLastCalledWith(
        expect.objectContaining({ include_traded: true }),
      );
    });
  });

  it("counts active sheet filters on the toggle and clears them", async () => {    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();
    renderPage(<CollectionPage />);
    const toggle = screen.getByRole("button", { name: /filters/i });
    await user.click(toggle);
    await user.selectOptions(screen.getByLabelText("Status"), "wishlist");
    await user.type(screen.getByLabelText("Pieces"), "1000");
    expect(toggle).toHaveTextContent("Filters (2)");
    await user.click(screen.getByRole("button", { name: /clear filters/i }));
    expect(toggle).toHaveTextContent("Filters");
    await waitFor(() => {
      expect(listItems).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: "", min_pieces: undefined, max_pieces: undefined }),
      );
    });
  });

  it("passes search input to the API", async () => {
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();
    renderPage(<CollectionPage />);
    await user.type(screen.getByLabelText(/search collection/i), "ravens");
    await waitFor(() => {
      expect(listItems).toHaveBeenLastCalledWith(expect.objectContaining({ q: "ravens" }));
    });
  });

  it("shows API errors without crashing", async () => {
    vi.mocked(listItems).mockRejectedValue(new Error("boom"));
    renderPage(<CollectionPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/could not load/i);
  });
});

describe("AddItemPage", () => {
  it("submits the minimal puzzle payload", async () => {
    vi.mocked(addItem).mockResolvedValue(makeItem());
    const user = userEvent.setup();
    renderPage(<AddItemPage />);

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await user.type(screen.getByLabelText(/^pieces \*/i), "1000");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    await waitFor(() => {
      expect(addItem).toHaveBeenCalledWith(
        expect.objectContaining({
          puzzle: expect.objectContaining({
            brand: "Ravensburger",
            title: "Blossom Bounty",
            piece_count: 1000,
          }),
          status: "unopened",
          missing_pieces: 0,
          tags: [],
        }),
      );
    });
  });

  it("rejects submission without the required fields", async () => {
    const user = userEvent.setup();
    renderPage(<AddItemPage />);
    await user.click(screen.getByRole("button", { name: /add to collection/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /brand, title, and piece count are required/i,
    );
    expect(addItem).not.toHaveBeenCalled();
  });

  it("asks for the lender when adding directly as lent out", async () => {
    vi.mocked(addItem).mockResolvedValue(makeItem({ status: "lent_out", borrower: "Sam" }));
    const user = userEvent.setup();
    renderPage(<AddItemPage />);

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Winter Scene");
    await user.type(screen.getByLabelText(/^pieces \*/i), "500");
    await user.selectOptions(screen.getByLabelText(/^status/i), "lent_out");
    await user.type(screen.getByLabelText(/^lent to \*/i), "Sam");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    await waitFor(() => {
      expect(addItem).toHaveBeenCalledWith(
        expect.objectContaining({ status: "lent_out", borrower: "Sam" }),
      );
    });
  });

  it("surfaces API validation errors", async () => {
    vi.mocked(addItem).mockRejectedValue(
      new ApiError(422, "BORROWER_REQUIRED: lender name is required for lent_out status"),
    );
    const user = userEvent.setup();
    renderPage(<AddItemPage />);
    await user.type(screen.getByLabelText(/^brand \*/i), "B");
    await user.type(screen.getByLabelText(/^title \*/i), "T");
    await user.type(screen.getByLabelText(/^pieces \*/i), "100");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/BORROWER_REQUIRED/i);
  });

  // ---- Duplicate guard (v0.22) ----------------------------------------------

  it("offers the existing puzzle before saving a second copy", async () => {
    vi.mocked(findDuplicates).mockResolvedValue([
      {
        id: "item-9",
        status: "wishlist",
        brand: "Ravensburger",
        title: "Blossom Bounty",
        piece_count: 1000,
      },
    ]);
    vi.mocked(addItem).mockResolvedValue(makeItem());
    const user = userEvent.setup();
    renderPage(<AddItemPage />);

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await user.type(screen.getByLabelText(/^pieces \*/i), "1000");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    // The guard stops the save and names the shelf copy.
    const notice = await screen.findByTestId("duplicate-notice");
    expect(notice).toBeVisible();
    expect(within(notice).getByText("Wishlist")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Blossom Bounty" }),
    ).toHaveAttribute("href", "/items/item-9");
    expect(addItem).not.toHaveBeenCalled();

    // "Add anyway" saves the deliberate second copy.
    await user.click(screen.getByRole("button", { name: /add anyway/i }));
    await waitFor(() => expect(addItem).toHaveBeenCalledTimes(1));
  });

  it("editing the form dismisses a stale duplicate notice", async () => {
    vi.mocked(findDuplicates).mockResolvedValue([
      {
        id: "item-9",
        status: "unopened",
        brand: "Ravensburger",
        title: "Blossom Bounty",
        piece_count: 1000,
      },
    ]);
    const user = userEvent.setup();
    renderPage(<AddItemPage />);

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await user.type(screen.getByLabelText(/^pieces \*/i), "1000");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));
    expect(await screen.findByTestId("duplicate-notice")).toBeVisible();

    await user.type(screen.getByLabelText(/^title \*/i), "!");
    expect(screen.queryByTestId("duplicate-notice")).toBeNull();
  });

  // ---- Multi-puzzle packages (v0.23) ----------------------------------------

  it("adds a multi-puzzle box with one member per row", async () => {
    vi.mocked(addPack).mockResolvedValue([
      makeItem({ id: "item-a" }, { title: "Farm Friends" }),
      makeItem({ id: "item-b" }, { title: "Farm Friends" }),
    ]);
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={["/items/new"]}>
            <Routes>
              <Route path="/items/new" element={<AddItemPage />} />
              <Route path="/" element={<CollectionPage />} />
              <Route path="/items/:id" element={<ItemDetailPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Farm Friends");
    await user.type(screen.getByLabelText(/^barcode/i), "4001234567");
    await user.click(screen.getByRole("checkbox", { name: /contains multiple puzzles/i }));
    expect(screen.getByTestId("pack-editor")).toBeVisible();

    await user.type(screen.getByLabelText("Pieces for puzzle 1"), "500");
    await user.type(screen.getByLabelText("Pieces for puzzle 2"), "1000");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    await waitFor(() =>
      expect(addPack).toHaveBeenCalledWith(
        expect.objectContaining({
          pack: expect.objectContaining({
            brand: "Ravensburger",
            title: "Farm Friends",
            barcode: "4001234567",
          }),
          members: [{ piece_count: 500 }, { piece_count: 1000 }],
        }),
      ),
    );
    expect(addItem).not.toHaveBeenCalled();
    // Lands on the collection with the head count.
    expect(
      await screen.findByText("Added 2 puzzles to your collection."),
    ).toBeVisible();
  });

  it("offers the pack flow when the guard recognizes a pack barcode", async () => {
    vi.mocked(findDuplicates).mockResolvedValue([
      {
        id: "item-9",
        status: "completed",
        brand: "Ravensburger",
        title: "Farm Friends",
        piece_count: 500,
        pack_index: 1,
        pack_size: 3,
        pack_label: "Cow",
      },
      {
        id: "item-10",
        status: "unopened",
        brand: "Ravensburger",
        title: "Farm Friends",
        piece_count: 500,
        pack_index: 2,
        pack_size: 3,
        pack_label: "Pig",
      },
    ]);
    vi.mocked(getPackByBarcode).mockResolvedValue([
      { ...makeItem().puzzle, piece_count: 500, pack_index: 1, pack_size: 3, pack_label: "Cow" },
      { ...makeItem().puzzle, piece_count: 500, pack_index: 2, pack_size: 3, pack_label: "Pig" },
      { ...makeItem().puzzle, piece_count: 1000, pack_index: 3, pack_size: 3, pack_label: "Barn" },
    ]);
    const user = userEvent.setup();
    renderPage(<AddItemPage />);

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Farm Friends");
    await user.type(screen.getByLabelText(/^pieces \*/i), "500");
    await user.type(screen.getByLabelText(/^barcode/i), "4001234567");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    // The guard names the box and its owned members.
    const notice = await screen.findByTestId("duplicate-notice");
    expect(notice).toHaveTextContent("This barcode is a 3-puzzle pack — you own 2 of 3.");
    expect(screen.queryByRole("button", { name: /add anyway/i })).toBeNull();

    // One tap switches to the pack editor, prefilled from the catalog.
    await user.click(screen.getByRole("button", { name: /add as a pack/i }));
    await waitFor(() => expect(getPackByBarcode).toHaveBeenCalledWith("4001234567"));
    expect(screen.getByTestId("pack-editor")).toBeVisible();
    expect(screen.getByLabelText("Pieces for puzzle 1")).toHaveValue(500);
    expect(screen.getByLabelText("Pieces for puzzle 3")).toHaveValue(1000);
    expect(screen.getByLabelText("Name for puzzle 1")).toHaveValue("Cow");
    expect(addItem).not.toHaveBeenCalled();
    expect(addPack).not.toHaveBeenCalled();
  });
});

describe("LogCompletionPage", () => {
  function renderAtLogPage() {
    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={["/items/item-1/log"]}>
            <Routes>
              <Route path="/items/:id/log" element={<LogCompletionPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );
  }

  function makeCompletion(): CompletionOut {
    return {
      id: "completion-1",
      item_id: "item-1",
      user_id: "user-1",
      user_display_name: "",
      finished_at: "2025-12-01",
      active_seconds: 0,
      mode: "casual",
      group_size: 1,
      notes: null,
      created_at: "2025-12-01T10:00:00Z",
      piece_count: 1000,
      pieces_per_minute: 0,
    };
  }

  it("logs an untimed completion when no time is entered", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));

    await waitFor(() =>
      expect(logCompletion).toHaveBeenCalledWith(
        expect.objectContaining({ item_id: "item-1", active_seconds: 0, mode: "casual" }),
      ),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("sends the entered time and mode", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.type(await screen.findByLabelText(/^hours$/i), "1");
    await userEvent.type(screen.getByLabelText(/^minutes$/i), "30");
    await userEvent.selectOptions(screen.getByLabelText(/^mode$/i), "competition");
    await userEvent.click(screen.getByRole("button", { name: /log completion/i }));

    await waitFor(() =>
      expect(logCompletion).toHaveBeenCalledWith(
        expect.objectContaining({ active_seconds: 5400, mode: "competition" }),
      ),
    );
  });

  // ---- Reshelve prompt (v0.21) ---------------------------------------------

  it("asks where the puzzle lives now after logging, and saves the shelf", async () => {
    // The session datalist cache would mask this test's shelf vocabulary.
    clearSuggestionsCache();
    vi.mocked(getItem).mockResolvedValue(
      makeItem({ storage_location: "Coffee table" }, { title: "Blossom Bounty" }),
    );
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    vi.mocked(fetchSuggestions).mockResolvedValue({
      tags: [],
      locations: ["Coffee table", "Shelf A"],
      borrowers: [],
    });
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));

    // The form is replaced by the reshelve prompt, prefilled.
    const prompt = await screen.findByTestId("reshelve-prompt");
    expect(prompt).toBeVisible();
    expect(screen.getByTestId("reshelve-input")).toHaveValue("Coffee table");

    await userEvent.click(screen.getByRole("button", { name: "Shelf A" }));
    await userEvent.click(screen.getByRole("button", { name: /save location/i }));
    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", { storage_location: "Shelf A" }),
    );
    await waitFor(() => expect(screen.queryByTestId("reshelve-prompt")).toBeNull());
  });

  it("skipping keeps the stored location untouched", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem({ storage_location: "Shelf A" }));
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));
    await userEvent.click(await screen.findByRole("button", { name: "Skip" }));

    await waitFor(() => expect(screen.queryByTestId("reshelve-prompt")).toBeNull());
    expect(updateItem).not.toHaveBeenCalled();
  });

  it("retires the prompt for the device when asked not to show it again", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));
    await userEvent.click(
      await screen.findByRole("checkbox", { name: /don't ask after completions/i }),
    );

    expect(window.localStorage.getItem("piecekeeper-reshelve-prompt")).toBe("off");
    await waitFor(() => expect(screen.queryByTestId("reshelve-prompt")).toBeNull());
    expect(updateItem).not.toHaveBeenCalled();
  });

  it("goes straight to the item when the prompt pref is off", async () => {
    window.localStorage.setItem("piecekeeper-reshelve-prompt", "off");
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));

    await waitFor(() => expect(logCompletion).toHaveBeenCalled());
    expect(screen.queryByTestId("reshelve-prompt")).toBeNull();
    expect(getItem).toHaveBeenCalledTimes(1); // the title lookup only
  });

  // ---- Pieces on the way back (v0.22) ----------------------------------------

  it("records missing pieces in the same breath as the shelf", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem({ storage_location: "Shelf A" }));
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Missing some" }),
    );
    const count = screen.getByTestId("reshelve-missing");
    await userEvent.clear(count);
    await userEvent.type(count, "2");
    await userEvent.click(screen.getByRole("button", { name: /save location/i }));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", {
        storage_location: "Shelf A",
        missing_pieces: 2,
      }),
    );
  });

  it("all there clears a recorded missing count; an ignored row changes nothing", async () => {
    vi.mocked(getItem).mockResolvedValue(
      makeItem({ storage_location: "Shelf A", missing_pieces: 3 }),
    );
    vi.mocked(logCompletion).mockResolvedValue(makeCompletion());
    renderAtLogPage();

    await userEvent.click(await screen.findByRole("button", { name: /log completion/i }));
    await userEvent.click(
      await screen.findByRole("button", { name: "All there" }),
    );
    await userEvent.click(screen.getByRole("button", { name: /save location/i }));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", {
        storage_location: "Shelf A",
        missing_pieces: 0,
      }),
    );
  });
});

describe("StatsPage", () => {
  it("renders summary cards and the bucket table", async () => {
    vi.mocked(fetchStatsSummary).mockResolvedValue({
      completions: 3,
      total_active_seconds: 39000,
      total_pieces: 4500,
      pieces_per_minute: 6.92,
      by_bucket: [
        { label: "<500", completions: 0, total_active_seconds: 0, total_pieces: 0, pieces_per_minute: 0 },
        { label: "500-999", completions: 1, total_active_seconds: 3000, total_pieces: 500, pieces_per_minute: 10 },
        { label: "1000-1499", completions: 1, total_active_seconds: 6000, total_pieces: 1000, pieces_per_minute: 10 },
        { label: "1500-1999", completions: 0, total_active_seconds: 0, total_pieces: 0, pieces_per_minute: 0 },
        { label: "2000-2999", completions: 0, total_active_seconds: 0, total_pieces: 0, pieces_per_minute: 0 },
        { label: "3000+", completions: 1, total_active_seconds: 30000, total_pieces: 3000, pieces_per_minute: 6 },
      ],
    });
    renderPage(<StatsPage />);
    expect(await screen.findByText("puzzles completed")).toBeVisible();
    expect(screen.getByText("3")).toBeVisible();
    expect(screen.getByText("4,500")).toBeVisible();
    expect(screen.getByText("6.9")).toBeVisible(); // pieces/min, 1 decimal
    expect(screen.getByText("500-999")).toBeVisible();
    expect(screen.getByText("3000+")).toBeVisible();
  });

  it("prompts to log completions when empty", async () => {
    vi.mocked(fetchStatsSummary).mockResolvedValue({
      completions: 0,
      total_active_seconds: 0,
      total_pieces: 0,
      pieces_per_minute: 0,
      by_bucket: [],
    });
    renderPage(<StatsPage />);
    expect(await screen.findByText(/log completions to see your speed/i)).toBeVisible();
  });
});

describe("AddItemPage suggestion datalists (v0.17)", () => {
  it("offers previously used tags, locations, and lender names while typing", async () => {
    clearSuggestionsCache();
    vi.mocked(fetchSuggestions).mockResolvedValue({
      tags: ["spring"],
      locations: ["Shelf A"],
      borrowers: ["Sam"],
    });
    const user = userEvent.setup();
    renderPage(<AddItemPage />);

    // The inputs reference the shared datalists; the lists carry the values
    // the user (or their household) has used before.
    expect(screen.getByLabelText(/storage location/i)).toHaveAttribute("list", "pk-locations");
    await waitFor(() => {
      const option = document.querySelector("#pk-locations option") as HTMLOptionElement | null;
      expect(option?.value).toBe("Shelf A");
    });
    const tagOption = document.querySelector("#pk-tags option") as HTMLOptionElement | null;
    expect(tagOption?.value).toBe("spring");

    // The lender field appears only for lent-out adds, wired the same way.
    await user.selectOptions(screen.getByLabelText(/^status$/i), "lent_out");
    expect(screen.getByLabelText(/lent to \*/i)).toHaveAttribute("list", "pk-borrowers");
    const borrowerOption = document.querySelector(
      "#pk-borrowers option",
    ) as HTMLOptionElement | null;
    expect(borrowerOption?.value).toBe("Sam");
  });

  it("renders fine with no history (empty datalists, free text still allowed)", async () => {
    clearSuggestionsCache();
    vi.mocked(fetchSuggestions).mockResolvedValue({ tags: [], locations: [], borrowers: [] });
    renderPage(<AddItemPage />);
    expect(await screen.findByLabelText(/^brand \*/i)).toBeVisible();
    expect(document.querySelector("#pk-locations")).not.toBeNull();
    expect(document.querySelector("#pk-locations option")).toBeNull();
  });
});

describe("AddItemPage box photo (v0.18)", () => {
  function renderAddFlow() {
    return render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={["/items/new"]}>
            <Routes>
              <Route path="/items/new" element={<AddItemPage />} />
              <Route path="/items/:id" element={<ItemDetailPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );
  }

  async function fillAndPick(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await user.type(screen.getByLabelText(/^pieces \*/i), "1000");
    const file = new File(["box"], "box.png", { type: "image/png" });
    fireEvent.change(screen.getByTestId("box-photo-input"), { target: { files: [file] } });
    return file;
  }

  it("uploads the picked photo to the new catalog entry after saving", async () => {
    vi.mocked(addItem).mockResolvedValue(makeItem());
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(uploadPuzzleImage).mockResolvedValue(makeItem().puzzle);
    const user = userEvent.setup();
    renderAddFlow();

    const file = await fillAndPick(user);
    // The picker reflects the choice (preview object URLs are jsdom-less;
    // the button label is the observable).
    expect(screen.getByRole("button", { name: "Replace photo" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    await waitFor(() => expect(addItem).toHaveBeenCalled());
    await waitFor(() =>
      expect(uploadPuzzleImage).toHaveBeenCalledWith("puzzle-1", file),
    );
    // Navigation still lands on the item page.
    expect(await screen.findByRole("heading", { name: "Blossom Bounty" })).toBeVisible();
    expect(screen.queryByTestId("image-upload-notice")).toBeNull();
  });

  it("keeps the saved puzzle and says so when the photo upload fails", async () => {
    vi.mocked(addItem).mockResolvedValue(makeItem());
    vi.mocked(getItem).mockResolvedValue(makeItem());
    vi.mocked(uploadPuzzleImage).mockRejectedValue(new ApiError(413, "Photo too large"));
    const user = userEvent.setup();
    renderAddFlow();

    await fillAndPick(user);
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    const notice = await screen.findByTestId("image-upload-notice");
    expect(notice).toHaveTextContent(/box photo did not upload/i);
    // The puzzle is there — the add was not lost.
    expect(screen.getByRole("heading", { name: "Blossom Bounty" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByTestId("image-upload-notice")).toBeNull();
  });

  it("saves without a photo and leaves the upload endpoint untouched", async () => {
    vi.mocked(addItem).mockResolvedValue(makeItem());
    vi.mocked(getItem).mockResolvedValue(makeItem());
    const user = userEvent.setup();
    renderAddFlow();

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await user.type(screen.getByLabelText(/^pieces \*/i), "1000");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    expect(await screen.findByRole("heading", { name: "Blossom Bounty" })).toBeVisible();
    expect(uploadPuzzleImage).not.toHaveBeenCalled();
  });
});

// ---- Collection page size (v0.21) --------------------------------------------

describe("CollectionPage page size", () => {
  function pageOf(total: number) {
    return async (params?: { status?: string }) =>
      params?.status === "lent_out"
        ? { items: [], total: 0 } // the loans summary has its own query
        : ({
            items:
              total > 0
                ? [
                    makeItem(),
                    makeItem({ id: "item-2" }, { id: "puzzle-2", title: "Winter Scene" }),
                  ]
                : [],
            total,
          }) as never;
  }

  it("applies the saved per-page choice instead of the default", async () => {
    window.localStorage.setItem("piecekeeper-collection-page-size", "24");
    vi.mocked(listItems).mockImplementation(pageOf(30));
    renderPage(<CollectionPage />);
    expect(await screen.findByText("Blossom Bounty")).toBeVisible();
    // One page of 30 at size 24 — but the saved choice drove the fetch.
    expect(listItems).toHaveBeenCalledWith(expect.objectContaining({ limit: 24 }));
    expect(screen.getByTestId("page-size")).toHaveValue("24");
  });

  it("falls back to the default for unknown stored values", async () => {
    window.localStorage.setItem("piecekeeper-collection-page-size", "seventeen");
    vi.mocked(listItems).mockImplementation(pageOf(10));
    renderPage(<CollectionPage />);
    await screen.findByText("Blossom Bounty");
    expect(listItems).toHaveBeenCalledWith(expect.objectContaining({ limit: 48 }));
  });

  it("keeps the bar on a single page: count plus the per-page select", async () => {
    vi.mocked(listItems).mockImplementation(pageOf(30));
    renderPage(<CollectionPage />);
    expect(await screen.findByText("30 puzzles")).toBeVisible();
    expect(screen.getByTestId("page-size")).toHaveValue("48");
    // No pager on one page — the count and the select are the whole bar.
    expect(screen.queryByRole("button", { name: "Previous" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
  });

  it("changing the size refetches at the new limit and snaps to page 1", async () => {
    vi.mocked(listItems).mockImplementation(pageOf(300));
    const user = userEvent.setup();
    renderPage(<CollectionPage />);
    expect(await screen.findByText("Blossom Bounty")).toBeVisible();

    // Move to page 2, then widen the page: the next fetch starts over.
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(listItems).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 48, offset: 48 }),
      ),
    );
    await user.selectOptions(screen.getByTestId("page-size"), "96");
    await waitFor(() =>
      expect(listItems).toHaveBeenLastCalledWith(
        expect.objectContaining({ limit: 96, offset: 0 }),
      ),
    );
    expect(screen.getByTestId("page-size")).toHaveValue("96");
    // The choice persists for the next visit.
    expect(window.localStorage.getItem("piecekeeper-collection-page-size")).toBe("96");
  });
});

// ---- Wishlist → owned one-tap (v0.22) -----------------------------------------

describe("ItemDetailPage wishlist → owned", () => {
  function renderAtItem() {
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

  it("one tap buys it, asks where it lives, and reloads without the button", async () => {
    let acquired = false;
    vi.mocked(getItem).mockImplementation(async () =>
      acquired ? makeItem({ status: "unopened", storage_location: "Shelf A" }) : makeItem({ status: "wishlist" }),
    );
    vi.mocked(updateItem).mockImplementation(async (_id, patch) => {
      if (patch.status === "unopened") acquired = true;
      return makeItem({
        status: patch.status ?? "unopened",
        storage_location: patch.storage_location ?? null,
      });
    });
    const user = userEvent.setup();
    renderAtItem();

    expect(await screen.findByRole("heading", { name: "Blossom Bounty" })).toBeVisible();
    expect(screen.getByTestId("acquired")).toBeVisible();

    await user.click(screen.getByTestId("acquired"));
    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", { status: "unopened" }),
    );

    // The reshelve prompt catches where the new puzzle landed.
    const prompt = await screen.findByTestId("reshelve-prompt");
    expect(prompt).toBeVisible();
    await user.type(screen.getByTestId("reshelve-input"), "Shelf A");
    await user.click(
      within(prompt).getByRole("button", { name: /save location/i }),
    );
    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-1", { storage_location: "Shelf A" }),
    );

    // The page reloads: the wishlist button is gone for good.
    await waitFor(() => expect(getItem).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByTestId("acquired")).toBeNull());
  });
});

// ---- Pack membership on the item page (v0.23) --------------------------------

describe("ItemDetailPage pack membership", () => {
  function renderAtItem() {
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

  it("shows the pack chip and links the rest of the box", async () => {
    vi.mocked(getItem).mockResolvedValue(
      makeItem(
        { id: "item-1", status: "completed" },
        { title: "Farm Friends", pack_index: 2, pack_size: 3, pack_label: "Pig" },
      ),
    );
    vi.mocked(listPackSiblings).mockResolvedValue([
      makeItem(
        { id: "item-2", status: "unopened" },
        { title: "Farm Friends", pack_index: 3, pack_size: 3, pack_label: "Barn" },
      ),
    ]);
    renderAtItem();

    expect(await screen.findByRole("heading", { name: "Farm Friends" })).toBeVisible();
    expect(screen.getByTestId("pack-chip")).toHaveTextContent("Part 2 of 3");
    expect(screen.getByText("Pig")).toBeVisible();

    const siblings = await screen.findByTestId("pack-siblings");
    expect(siblings).toBeVisible();
    expect(screen.getByRole("link", { name: "Barn" })).toHaveAttribute(
      "href",
      "/items/item-2",
    );
  });

  it("shows nothing pack-related for a single puzzle", async () => {
    vi.mocked(getItem).mockResolvedValue(makeItem());
    renderAtItem();

    expect(await screen.findByRole("heading", { name: "Blossom Bounty" })).toBeVisible();
    expect(screen.queryByTestId("pack-chip")).toBeNull();
    expect(screen.queryByTestId("pack-siblings")).toBeNull();
    expect(listPackSiblings).not.toHaveBeenCalled();
  });
});
