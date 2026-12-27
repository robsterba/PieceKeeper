import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { AppShell } from "../src/components/AppShell";
import { RecommendationsPage } from "../src/pages/RecommendationsPage";
import { ApiError } from "../src/api/client";
import type { RecommendationsOut } from "../src/api/recommendations";

vi.mock("../src/api/recommendations", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/recommendations")>();
  return {
    ...actual,
    listRecommendations: vi.fn(),
  };
});

import { listRecommendations } from "../src/api/recommendations";

vi.mock("../src/api/collection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/collection")>();
  return {
    ...actual,
    updateItem: vi.fn(),
  };
});

import { updateItem } from "../src/api/collection";

function makeRecommendations(
  overrides: Partial<RecommendationsOut> = {},
): RecommendationsOut {
  return {
    items: [
      {
        item_id: "item-wish",
        status: "wishlist",
        puzzle: {
          id: "puzzle-1",
          barcode: null,
          brand: "Pomegranate Artesa",
          title: "Sierra Spring",
          piece_count: 1000,
          artist: null,
          dimensions: null,
          image_url: "/api/v1/media/catalog/puzzle-1",
          source: "user",
          verified: false,
          verified_at: null,
          verified_by_user_id: null,
          workspace_id: null,
        },
        reason: "You have finished 3 Pomegranate Artesa puzzles",
        score: 3.5,
        source: "heuristic",
        sponsored: false,
      },
      {
        item_id: "item-unopened",
        status: "unopened",
        puzzle: {
          id: "puzzle-2",
          barcode: null,
          brand: "Gibsons",
          title: "Harbour Lights",
          piece_count: 3000,
          artist: null,
          dimensions: null,
          image_url: null,
          source: "user",
          verified: false,
          verified_at: null,
          verified_by_user_id: null,
          workspace_id: null,
        },
        reason: "A fresh change of pace for you",
        score: 0.4,
        source: "heuristic",
        sponsored: false,
      },
    ],
    narrative: null,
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
});

describe("RecommendationsPage", () => {
  it("renders ranked ideas with reason, status badge, and item links", async () => {
    vi.mocked(listRecommendations).mockResolvedValue(makeRecommendations());
    renderPage(<RecommendationsPage />);
    expect(await screen.findByText("Sierra Spring")).toBeVisible();
    // v0.11.0: the box image leads each card.
    expect(
      await screen.findByRole("img", { name: /Sierra Spring/ }),
    ).toHaveAttribute("src", "/api/v1/media/catalog/puzzle-1");
    expect(screen.getByText("Pomegranate Artesa · 1,000 pieces")).toBeVisible();
    expect(screen.getByText("You have finished 3 Pomegranate Artesa puzzles")).toBeVisible();
    expect(screen.getByText("Wishlist")).toBeVisible();
    expect(screen.getByText("Unopened")).toBeVisible();
    const links = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("href")?.startsWith("/items/"));
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "/items/item-wish");
    expect(links[1]).toHaveAttribute("href", "/items/item-unopened");
  });

  it("shows the narrative card only when the worker produced one", async () => {
    vi.mocked(listRecommendations).mockResolvedValue(
      makeRecommendations({
        narrative: {
          text: "Your Pomegranate streak is strong — start Sierra Spring.",
          model: "llama3.2",
          computed_at: "2026-12-05T10:00:00Z",
        },
      }),
    );
    renderPage(<RecommendationsPage />);
    expect(
      await screen.findByText("Your Pomegranate streak is strong — start Sierra Spring."),
    ).toBeVisible();
    expect(screen.getByText("llama3.2")).toBeVisible();
  });

  it("flips a wishlist card to owned with one tap and re-ranks", async () => {
    const user = userEvent.setup();
    let calls = 0;
    vi.mocked(listRecommendations).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return makeRecommendations();
      const bought = makeRecommendations();
      bought.items = bought.items.map((rec) =>
        rec.item_id === "item-wish" ? { ...rec, status: "unopened" } : rec,
      );
      return bought;
    });
    renderPage(<RecommendationsPage />);
    expect(await screen.findByText("Sierra Spring")).toBeVisible();
    expect(screen.getByRole("button", { name: "I bought this" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "I bought this" }));

    await waitFor(() =>
      expect(updateItem).toHaveBeenCalledWith("item-wish", { status: "unopened" }),
    );
    // The list re-ranks with the puzzle now owned: the button is gone.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "I bought this" })).toBeNull(),
    );
    expect(listRecommendations).toHaveBeenCalledTimes(2);
  });

  it("hides the narrative card when none is cached", async () => {
    vi.mocked(listRecommendations).mockResolvedValue(makeRecommendations());
    renderPage(<RecommendationsPage />);
    await screen.findByText("Sierra Spring");
    expect(screen.queryByText("llama3.2")).toBeNull();
  });

  it("marks sponsored slots with a chip (§14 hook)", async () => {
    vi.mocked(listRecommendations).mockResolvedValue(
      makeRecommendations({
        items: [
          {
            ...makeRecommendations().items[0],
            sponsored: true,
            source: "sponsored",
          },
        ],
      }),
    );
    renderPage(<RecommendationsPage />);
    expect(await screen.findByText("Sponsored")).toBeVisible();
  });

  it("shows the empty state when there is nothing to suggest", async () => {
    vi.mocked(listRecommendations).mockResolvedValue({ items: [], narrative: null });
    renderPage(<RecommendationsPage />);
    expect(
      await screen.findByText(/nothing to suggest yet/i),
    ).toBeVisible();
  });

  it("surfaces API errors", async () => {
    vi.mocked(listRecommendations).mockRejectedValue(new ApiError(401, "Not authenticated"));
    renderPage(<RecommendationsPage />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Not authenticated");
  });
});

describe("AppShell", () => {
  it("links to Collection and Discover for signed-in users", async () => {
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
    render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter>
            <AppShell>
              <p>content</p>
            </AppShell>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );
    expect(await screen.findByRole("link", { name: "Collection" })).toHaveAttribute("href", "/");
    expect(await screen.findByRole("link", { name: "Discover" })).toHaveAttribute("href", "/discover");
  });
});
