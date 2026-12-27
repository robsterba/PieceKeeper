import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { ItemCard } from "../src/components/ItemCard";
import { MiniCard } from "../src/components/MiniCard";
import { CollectionPage } from "../src/pages/CollectionPage";
import type { CollectionItemOut } from "../src/api/collection";

vi.mock("../src/api/collection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/collection")>();
  return {
    ...actual,
    listItems: vi.fn(),
  };
});

import { listItems } from "../src/api/collection";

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

function renderPage() {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter>
          <CollectionPage />
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(listItems).mockReset();
});

describe("ItemCard views", () => {
  it("leads with the box image", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard item={makeItem({}, { image_url: "https://example.com/box.jpg" })} />
      </MemoryRouter>
      </AuthProvider>,
    );
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("src", "https://example.com/box.jpg");
    expect(img).toHaveAttribute("alt", "Ravensburger Blossom Bounty");
    expect(screen.getByText("Blossom Bounty")).toBeVisible();
  });

  it("grid variant shows a placeholder when the entry has no image", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard item={makeItem()} />
      </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("No image")).toBeVisible();
  });

  it("falls back to the placeholder when the image URL fails to load", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
        <ItemCard item={makeItem({}, { image_url: "https://example.com/missing.jpg" })} />
      </MemoryRouter>
      </AuthProvider>,
    );
    fireEvent.error(screen.getByRole("img"));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText("No image")).toBeVisible();
  });
});

describe("MiniCard (covers view)", () => {
  it("shows only the image with a completed check for solved puzzles", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <MiniCard item={makeItem({ status: "completed" }, { image_url: "https://example.com/box.jpg" })} />
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(
      screen.getByRole("img", { name: "Ravensburger Blossom Bounty" }),
    ).toHaveAttribute("src", "https://example.com/box.jpg");
    // The completed mark is a check with an accessible name, not text.
    expect(screen.getByRole("img", { name: "Completed" })).toBeVisible();
    expect(screen.queryByText("Blossom Bounty")).toBeNull();
  });

  it("shows no check when the puzzle is not completed", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <MiniCard item={makeItem({ status: "unopened" }, { image_url: "https://example.com/box.jpg" })} />
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole("img", { name: "Ravensburger Blossom Bounty" })).toBeVisible();
    expect(screen.queryByRole("img", { name: "Completed" })).toBeNull();
  });

  it("draws one colored check per household member who finished it (v0.20)", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <MiniCard
            item={makeItem(
              {
                status: "completed",
                household: [
                  { user_id: "u-rob", display_name: "Rob", last_finished_at: "2026-12-01", completions_count: 1, color: "blue" },
                  { user_id: "u-sam", display_name: "Sam", last_finished_at: "2026-12-02", completions_count: 1, color: "purple" },
                ],
              },
              { image_url: "https://example.com/box.jpg" },
            )}
          />
        </MemoryRouter>
      </AuthProvider>,
    );
    const rob = screen.getByRole("img", { name: "Completed by Rob" });
    const sam = screen.getByRole("img", { name: "Completed by Sam" });
    expect(rob).toHaveStyle({ background: "var(--member-blue)" });
    expect(sam).toHaveStyle({ background: "var(--member-purple)" });
  });

  it("renders the default green for members without a chosen color", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <MiniCard
            item={makeItem(
              {
                status: "completed",
                household: [
                  { user_id: "u-rob", display_name: "Rob", last_finished_at: "2026-12-01", completions_count: 1, color: null },
                ],
              },
              { image_url: "https://example.com/box.jpg" },
            )}
          />
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole("img", { name: "Completed by Rob" })).toHaveStyle({
      background: "var(--success-strong)",
    });
  });

  it("keeps the completed checks on a traded-away puzzle and marks it gone (v0.24)", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <MiniCard
            item={makeItem(
              {
                status: "traded_away",
                completed_at: "2026-11-03",
                household: [
                  { user_id: "u-rob", display_name: "Rob", last_finished_at: "2026-11-03", completions_count: 1, color: "blue" },
                ],
              },
              { image_url: "https://example.com/box.jpg" },
            )}
          />
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole("img", { name: "Completed by Rob" })).toBeVisible();
    expect(screen.getByRole("img", { name: "Traded away" })).toBeVisible();
  });

  it("marks a never-solved traded-away puzzle gone without a check", () => {
    render(
      <AuthProvider>
        <MemoryRouter>
          <MiniCard
            item={makeItem(
              { status: "traded_away", completed_at: null },
              { image_url: "https://example.com/box.jpg" },
            )}
          />
        </MemoryRouter>
      </AuthProvider>,
    );
    expect(screen.getByRole("img", { name: "Traded away" })).toBeVisible();
    expect(screen.queryByRole("img", { name: "Completed" })).toBeNull();
  });
});

describe("CollectionPage view toggle", () => {
  it("defaults to the grid view and switches to covers on demand", async () => {
    const user = userEvent.setup();
    vi.mocked(listItems).mockImplementation(async (params) =>
      params && params.status === "lent_out"
        ? { items: [], total: 0 } // the loans summary has its own query
        : {
            items: [makeItem({}, { image_url: "https://example.com/box.jpg" })],
            total: 1,
          },
    );
    renderPage();

    expect(await screen.findByRole("img")).toBeVisible();
    expect(screen.getByText("Blossom Bounty")).toBeVisible();
    const coversButton = screen.getByRole("button", { name: "Covers" });
    expect(coversButton).toHaveAttribute("aria-pressed", "false");

    await user.click(coversButton);
    // Covers keeps the image, drops the text.
    expect(screen.getByRole("img")).toBeVisible();
    expect(screen.queryByText("Blossom Bounty")).toBeNull();
    expect(screen.getByRole("button", { name: "Covers" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(window.localStorage.getItem("piecekeeper-collection-view")).toBe("mini");

    await user.click(screen.getByRole("button", { name: "Grid" }));
    expect(screen.getByText("Blossom Bounty")).toBeVisible();
    expect(window.localStorage.getItem("piecekeeper-collection-view")).toBe("grid");
  });

  it("opens in the covers view when that was the last choice", async () => {
    window.localStorage.setItem("piecekeeper-collection-view", "mini");
    vi.mocked(listItems).mockImplementation(async (params) =>
      params && params.status === "lent_out"
        ? { items: [], total: 0 } // the loans summary has its own query
        : {
            items: [makeItem({ status: "completed" }, { image_url: "https://example.com/box.jpg" })],
            total: 1,
          },
    );
    renderPage();

    await screen.findByRole("img", { name: "Ravensburger Blossom Bounty" });
    expect(screen.queryByText("Blossom Bounty")).toBeNull();
    expect(screen.getByRole("img", { name: "Completed" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Covers" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("migrates the legacy list choice to covers", async () => {
    window.localStorage.setItem("piecekeeper-collection-view", "list");
    vi.mocked(listItems).mockImplementation(async (params) =>
      params && params.status === "lent_out"
        ? { items: [], total: 0 }
        : {
            items: [makeItem({}, { image_url: "https://example.com/box.jpg" })],
            total: 1,
          },
    );
    renderPage();

    await screen.findByRole("img");
    expect(screen.getByRole("button", { name: "Covers" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(window.localStorage.getItem("piecekeeper-collection-view")).toBe("mini");
  });
});
