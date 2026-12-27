import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { CollectionPage } from "../src/pages/CollectionPage";
import { ItemDetailPage } from "../src/pages/ItemDetailPage";
import { ItemCard } from "../src/components/ItemCard";
import { ItemsTable } from "../src/components/ItemsTable";
import { LoansSummary } from "../src/components/LoansSummary";
import { clearSuggestionsCache } from "../src/hooks/useSuggestions";
import {
  fetchSuggestions,
  getItem,
  listCompletions,
  listItems,
  updateItem,
  type CollectionItemOut,
} from "../src/api/collection";

vi.mock("../src/api/collection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/collection")>();
  return {
    ...actual,
    listItems: vi.fn(),
    getItem: vi.fn(),
    listCompletions: vi.fn(),
    updateItem: vi.fn(),
    fetchSuggestions: vi.fn(),
  };
});

import type { CollectionSort } from "../src/components/ItemsTable";

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
}

function makeItem(
  overrides: Partial<CollectionItemOut> = {},
  puzzle: Partial<CollectionItemOut["puzzle"]> = {},
): CollectionItemOut {
  return {
    id: "item-1",
    workspace_id: "ws-1",
    status: "in_collection",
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

function renderPage(element: React.ReactElement) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter>
          {element}
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  clearSuggestionsCache();
  vi.mocked(listItems).mockReset();
  vi.mocked(getItem).mockReset();
  vi.mocked(listCompletions).mockReset().mockResolvedValue([]);
  vi.mocked(updateItem).mockReset();
  // The suggestion datalists fetch once per session; default to an empty
  // vocabulary unless a test says otherwise.
  vi.mocked(fetchSuggestions)
    .mockReset()
    .mockResolvedValue({ tags: [], locations: [], borrowers: [] });
});

describe("ItemCard loan duration", () => {
  it("shows how long a lent-out puzzle has been gone", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard
          item={makeItem({
            status: "lent_out",
            borrower: "Sam",
            lent_out_at: daysAgo(40),
          })}
        />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByText(/Lent to Sam — out for 5 weeks/)).toBeVisible();
  });

  it("keeps recent loans in days", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard
          item={makeItem({ status: "lent_out", borrower: "Sam", lent_out_at: daysAgo(3) })}
        />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByText(/out for 3 days/)).toBeVisible();
  });
});

describe("LoansSummary", () => {
  it("lists loans with borrower, duration, and item links", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <LoansSummary
          items={[
            makeItem(
              { id: "item-9", status: "lent_out", borrower: "Sam", lent_out_at: daysAgo(40) },
              { title: "Bastion" },
            ),
          ]}
        />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByText(/Out on loan \(1\)/)).toBeVisible();
    const link = screen.getByRole("link", { name: "Bastion" });
    expect(link).toHaveAttribute("href", "/items/item-9");
    expect(screen.getByText(/lent to Sam — out for 5 weeks/)).toBeVisible();
  });

  it("renders nothing when nothing is out", () => {
    const { container } = render(
      <AuthProvider>
        <MemoryRouter>
        <LoansSummary items={[]} />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(container.querySelector(".card")).toBeNull();
  });

  it("marks a finished loan returned completed, then asks where it lives", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(fetchSuggestions).mockResolvedValue({
      tags: [],
      locations: ["Shelf A", "Closet"],
      borrowers: [],
    });
    vi.mocked(updateItem).mockImplementation(async (_id, patch) =>
      makeItem(
        {
          id: "item-9",
          status: patch.status ?? "completed",
          storage_location: patch.storage_location ?? null,
        },
        { title: "Bastion" },
      ),
    );
    render(
      <AuthProvider>
        <MemoryRouter>
        <LoansSummary
          items={[
            makeItem(
              {
                id: "item-9",
                status: "lent_out",
                borrower: "Sam",
                lent_out_at: daysAgo(3),
                completions_count: 2,
              },
              { title: "Bastion" },
            ),
          ]}
          onChanged={onChanged}
        />
      </MemoryRouter>
      </AuthProvider>,
    );

    await user.click(screen.getByTestId("return-item-9"));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-9", { status: "completed" }),
    );
    expect(await screen.findByTestId("reshelve-prompt")).toBeVisible();
    expect(onChanged).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Shelf A" }));
    await user.click(screen.getByRole("button", { name: /save location/i }));
    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-9", {
        storage_location: "Shelf A",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("reshelve-prompt")).toBeNull(),
    );
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("marks a never-finished loan returned unopened, and Skip keeps the shelf", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(updateItem).mockImplementation(async (_id, patch) =>
      makeItem({ status: patch.status ?? "unopened" }, { title: "Bastion" }),
    );
    render(
      <AuthProvider>
        <MemoryRouter>
        <LoansSummary
          items={[
            makeItem(
              {
                id: "item-9",
                status: "lent_out",
                borrower: "Sam",
                lent_out_at: daysAgo(3),
              },
              { title: "Bastion" },
            ),
          ]}
          onChanged={onChanged}
        />
      </MemoryRouter>
      </AuthProvider>,
    );

    await user.click(screen.getByTestId("return-item-9"));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-9", { status: "unopened" }),
    );
    await user.click(await screen.findByRole("button", { name: "Skip" }));
    await waitFor(() =>
      expect(screen.queryByTestId("reshelve-prompt")).toBeNull(),
    );
    expect(updateItem).toHaveBeenCalledTimes(1); // no location PATCH
    expect(onChanged).toHaveBeenCalledTimes(2);
  });
});

describe("ItemsTable", () => {
  const items = [
    makeItem({ id: "a" }, { title: "Alpha", piece_count: 500 }),
    makeItem({ id: "b", status: "lent_out", borrower: "Sam", lent_out_at: daysAgo(10) }, { title: "Beta", piece_count: 2000 }),
  ];

  it("renders dense rows with links, pieces, and badges", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemsTable items={items} sort="created_desc" onSortChange={() => undefined} />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole("link", { name: "Alpha" })).toHaveAttribute("href", "/items/a");
    expect(screen.getByText("2,000")).toBeVisible();
    expect(screen.getByText("Lent out")).toBeVisible();
    expect(screen.getByRole("columnheader", { name: "Pieces" })).toBeVisible();
  });

  it("maps header clicks to backend sorts and reflects the active one", async () => {
    const user = userEvent.setup();
    const onSortChange = vi.fn();
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemsTable items={items} sort="pieces_desc" onSortChange={onSortChange as (s: CollectionSort) => void} />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole("columnheader", { name: "Pieces ▼" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );

    await user.click(screen.getByRole("button", { name: "Pieces ▼" }));
    expect(onSortChange).toHaveBeenCalledWith("pieces_asc");

    await user.click(screen.getByRole("button", { name: "Added" }));
    expect(onSortChange).toHaveBeenCalledWith("created_asc");
  });
});

describe("CollectionPage table view and loans", () => {
  it("switches to the table, persists it, and shows the loans card", async () => {
    const user = userEvent.setup();
    const loan = makeItem(
      { id: "loan-1", status: "lent_out", borrower: "Sam", lent_out_at: daysAgo(40) },
      { title: "Bastion" },
    );
    const regular = makeItem({}, { title: "Harbor" });
    vi.mocked(listItems).mockImplementation(async (params) =>
      params && params.status === "lent_out"
        ? { items: [loan], total: 1 }
        : { items: [regular], total: 1 },
    );
    const original = renderPage(<CollectionPage />);

    // Loans card shows regardless of the active view.
    expect(await screen.findByText(/Out on loan \(1\)/)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByRole("columnheader", { name: "Title" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Harbor" })).toBeVisible();
    expect(window.localStorage.getItem("piecekeeper-collection-view")).toBe("table");

    // And the choice is honored on a fresh render.
    original.unmount();
    renderPage(<CollectionPage />);
    await screen.findByRole("columnheader", { name: "Title" });
  });

  it("opens in the table view when that was the last choice", async () => {
    window.localStorage.setItem("piecekeeper-collection-view", "table");
    vi.mocked(listItems).mockResolvedValue({ items: [], total: 0 });
    renderPage(<CollectionPage />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Table" })).toHaveAttribute(
        "aria-pressed",
        "true",
      ),
    );
  });
});

describe("ItemDetailPage box image", () => {
  it("leads the details card with the box image", async () => {
    vi.mocked(getItem).mockResolvedValue(
      makeItem({}, { image_url: "/api/v1/media/catalog/puzzle-1" }),
    );
    render(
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
    const img = await screen.findByRole("img");
    expect(img).toHaveAttribute("src", "/api/v1/media/catalog/puzzle-1");
    expect(img).toHaveAttribute("alt", "Ravensburger Blossom Bounty");
  });
});

describe("ItemDetailPage completed record (v0.24)", () => {
  it("shows the Completed chip beside the Traded away badge", async () => {
    vi.mocked(getItem).mockResolvedValue(
      makeItem({ status: "traded_away", completed_at: "2026-11-03" }),
    );
    render(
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
    const chip = await screen.findByTestId("completed-record-chip");
    expect(chip).toHaveTextContent(/completed/i);
    expect(screen.getByText("Traded away", { selector: ".badge" })).toBeVisible();
  });

  it("shows no chip for a traded-away puzzle that was never solved", async () => {
    vi.mocked(getItem).mockResolvedValue(
      makeItem({ status: "traded_away", completed_at: null }),
    );
    render(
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
    await screen.findByText("Traded away", { selector: ".badge" });
    expect(screen.queryByTestId("completed-record-chip")).toBeNull();
  });
});
