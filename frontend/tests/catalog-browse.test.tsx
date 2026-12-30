import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { AppShell } from "../src/components/AppShell";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { ApiError } from "../src/api/client";
import { CatalogDetailPage, formatPuzzleStats } from "../src/pages/CatalogDetailPage";
import { CatalogPage, packChipLabel } from "../src/pages/CatalogPage";
import type { PuzzleOut, PuzzleStatsOut } from "../src/api/catalog";

vi.mock("../src/api/catalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/api/catalog")>()),
  searchPuzzles: vi.fn(),
  getPuzzle: vi.fn(),
  fetchPuzzleStats: vi.fn(),
  listPuzzleCollections: vi.fn(),
  confirmPuzzle: vi.fn(),
  getPackByBarcode: vi.fn(),
}));

import {
  confirmPuzzle,
  fetchPuzzleStats,
  getPackByBarcode,
  getPuzzle,
  listPuzzleCollections,
  searchPuzzles,
} from "../src/api/catalog";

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

function renderPage(page: React.ReactElement) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter>{page}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

function renderDetail() {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={["/catalog/puzzle-1"]}>
          <Routes>
            <Route path="/catalog/:id" element={<CatalogDetailPage />} />
            <Route path="/admin" element={<p>admin area</p>} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(searchPuzzles).mockReset();
  vi.mocked(getPuzzle).mockReset();
  vi.mocked(fetchPuzzleStats).mockReset();
  vi.mocked(listPuzzleCollections).mockReset().mockResolvedValue([]);
  vi.mocked(confirmPuzzle).mockReset();
  vi.mocked(getPackByBarcode).mockReset().mockResolvedValue([]);
});

describe("formatPuzzleStats", () => {
  it("writes the counts in human copy with plurals", () => {
    const few: PuzzleStatsOut = { collections: 1, items: 1, completions: 1, solvers: 1 };
    expect(formatPuzzleStats(few)).toBe(
      "Held by 1 collection · 1 completion by 1 member",
    );
    const more: PuzzleStatsOut = { collections: 2, items: 3, completions: 3, solvers: 2 };
    expect(formatPuzzleStats(more)).toBe(
      "Held by 2 collections · 3 completions by 2 members",
    );
  });
});

describe("packChipLabel", () => {
  it("prefers the box's own label and falls back to position", () => {
    expect(packChipLabel(makePuzzle({ pack_label: "Sunset", pack_index: 1 }))).toBe(
      "Sunset",
    );
    expect(
      packChipLabel(makePuzzle({ pack_index: 2, pack_size: 4 })),
    ).toBe("Part 2 of 4");
    expect(packChipLabel(makePuzzle())).toBeNull();
  });
});

describe("CatalogPage", () => {
  it("lists entries as image-forward cards with verified badges and pack info", async () => {
    vi.mocked(searchPuzzles).mockResolvedValue({
      items: [
        makePuzzle({
          id: "p-verified",
          title: "Harbour Lights",
          brand: "Gibsons",
          image_url: "/api/v1/media/catalog/p-verified",
          verified: true,
        }),
        makePuzzle({
          id: "p-pack",
          title: "Lantern Box II",
          pack_index: 2,
          pack_size: 4,
        }),
      ],
      total: 2,
    });

    renderPage(<CatalogPage />);

    expect(await screen.findByText("Harbour Lights")).toBeVisible();
    expect(
      screen.getByRole("img", { name: /Harbour Lights/ }),
    ).toHaveAttribute("src", "/api/v1/media/catalog/p-verified");
    expect(screen.getByText("Gibsons · 1,000 pieces")).toBeVisible();

    const verifiedCard = screen.getByText("Harbour Lights").closest("li") as HTMLElement;
    expect(within(verifiedCard).getByTestId("verified-badge")).toHaveTextContent(
      "Verified",
    );
    expect(
      within(verifiedCard).getByRole("link", { name: "Harbour Lights" }),
    ).toHaveAttribute("href", "/catalog/p-verified");

    const packCard = screen.getByText("Lantern Box II").closest("li") as HTMLElement;
    expect(within(packCard).getByTestId("verified-badge")).toHaveTextContent(
      "Unverified",
    );
    expect(within(packCard).getByText("Part 2 of 4")).toBeVisible();

    expect(screen.getByText("2 entries")).toBeVisible();
  });

  it("debounces the search query into the shared endpoint", async () => {
    vi.mocked(searchPuzzles).mockResolvedValue({ items: [], total: 0 });
    renderPage(<CatalogPage />);

    await userEvent.type(screen.getByLabelText("Search catalog"), "bloss");

    await waitFor(() =>
      expect(searchPuzzles).toHaveBeenLastCalledWith("bloss", {
        limit: 24,
        offset: 0,
        verified: undefined,
        source: undefined,
      }),
    );
  });

  it("passes the verified chips and source select to the endpoint", async () => {
    vi.mocked(searchPuzzles).mockResolvedValue({ items: [], total: 0 });
    renderPage(<CatalogPage />);

    await userEvent.click(screen.getByRole("button", { name: "Unverified" }));
    await waitFor(() =>
      expect(searchPuzzles).toHaveBeenLastCalledWith("", {
        limit: 24,
        offset: 0,
        verified: false,
        source: undefined,
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Verified" }));
    await waitFor(() =>
      expect(searchPuzzles).toHaveBeenLastCalledWith("", {
        limit: 24,
        offset: 0,
        verified: true,
        source: undefined,
      }),
    );

    await userEvent.selectOptions(screen.getByLabelText("Source"), "user");
    await waitFor(() =>
      expect(searchPuzzles).toHaveBeenLastCalledWith("", {
        limit: 24,
        offset: 0,
        verified: true,
        source: "user",
      }),
    );
  });

  it("pages through results with the same offset arithmetic as moderation", async () => {
    const page = Array.from({ length: 24 }, (_, i) =>
      makePuzzle({ id: `p-${i}`, title: `Entry ${i}` }),
    );
    vi.mocked(searchPuzzles).mockResolvedValue({ items: page, total: 25 });

    renderPage(<CatalogPage />);

    expect(await screen.findByText("1–24 of 25")).toBeVisible();
    expect(screen.getByRole("button", { name: "‹ Prev" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Next ›" }));
    await waitFor(() =>
      expect(searchPuzzles).toHaveBeenLastCalledWith("", {
        limit: 24,
        offset: 24,
        verified: undefined,
        source: undefined,
      }),
    );
  });

  it("shows the house-voice empty state and a search-miss variant", async () => {
    vi.mocked(searchPuzzles).mockResolvedValue({ items: [], total: 0 });

    renderPage(<CatalogPage />);

    expect(
      await screen.findByText(/The community catalog is empty/),
    ).toBeVisible();
    expect(screen.getByRole("link", { name: "Scan a puzzle" })).toBeVisible();

    await userEvent.type(screen.getByLabelText("Search catalog"), "zzz");
    expect(await screen.findByText(/Nothing in the catalog matches/)).toBeVisible();
    expect(screen.queryByRole("link", { name: "Scan a puzzle" })).toBeNull();
  });

  it("surfaces API errors", async () => {
    vi.mocked(searchPuzzles).mockRejectedValue(new ApiError(401, "Not authenticated"));
    renderPage(<CatalogPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Not authenticated");
  });
});

describe("CatalogDetailPage", () => {
  const stats: PuzzleStatsOut = { collections: 2, items: 3, completions: 3, solvers: 2 };

  beforeEach(() => {
    vi.mocked(fetchPuzzleStats).mockResolvedValue(stats);
  });

  it("shows an entry's facts and stats line to a regular member, with no admin affordances", async () => {
    signIn(false);
    vi.mocked(getPuzzle).mockResolvedValue(
      makePuzzle({
        verified: true,
        verified_at: "2026-12-01T10:00:00Z",
        verified_by_user_id: "u2",
      }),
    );

    renderDetail();

    expect(await screen.findByRole("heading", { name: "Blossom Bounty" })).toBeVisible();
    expect(screen.getByText("Ravensburger")).toBeVisible();
    expect(screen.getByText("1,000")).toBeVisible();
    expect(screen.getByText("Maria Berg")).toBeVisible();
    expect(screen.getByText("70 x 50 cm")).toBeVisible();
    expect(screen.getByText("4001234567890")).toBeVisible();
    expect(screen.getByTestId("verified-badge")).toHaveTextContent("Verified");
    expect(screen.getByTestId("stats-line")).toHaveTextContent(
      "Held by 2 collections · 3 completions by 2 members",
    );

    // A regular member never sees moderation tools or workspace names.
    expect(screen.queryByRole("button", { name: "Verify" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit in admin" })).toBeNull();
    expect(screen.queryByTestId("entry-collections")).toBeNull();
    expect(listPuzzleCollections).not.toHaveBeenCalled();
  });

  it("lists pack members when the entry carries pack fields", async () => {
    signIn(false);
    vi.mocked(getPuzzle).mockResolvedValue(
      makePuzzle({ pack_index: 1, pack_size: 2 }),
    );
    vi.mocked(getPackByBarcode).mockResolvedValue([
      makePuzzle({ id: "puzzle-1", pack_index: 1, pack_size: 2 }),
      makePuzzle({
        id: "puzzle-2",
        title: "Lantern Box II",
        pack_index: 2,
        pack_size: 2,
        pack_label: "Harbour",
      }),
    ]);

    renderDetail();

    const members = await screen.findByTestId("pack-members");
    // The entry itself is not its own pack member.
    expect(within(members).getAllByRole("link")).toHaveLength(1);
    expect(
      within(members).getByRole("link", { name: "Harbour" }),
    ).toHaveAttribute("href", "/catalog/puzzle-2");
  });

  it("gives a superuser the collections usage list and the admin link", async () => {
    signIn(true);
    vi.mocked(getPuzzle).mockResolvedValue(makePuzzle());
    vi.mocked(listPuzzleCollections).mockResolvedValue([
      { workspace_id: "ws-1", workspace_name: "Rob's puzzles", is_personal: true, item_count: 2 },
      { workspace_id: "ws-2", workspace_name: "Puzzle Club", is_personal: false, item_count: 1 },
    ]);

    renderDetail();

    const usage = await screen.findByTestId("entry-collections");
    expect(within(usage).getByText("Rob's puzzles")).toBeVisible();
    expect(within(usage).getByText("2 items")).toBeVisible();
    expect(within(usage).getByText("Puzzle Club")).toBeVisible();
    expect(within(usage).getByText("1 item")).toBeVisible();
    expect(screen.getByRole("link", { name: "Edit in admin" })).toHaveAttribute(
      "href",
      "/admin?tab=catalog",
    );
    // Unverified entry: the one-tap verify is here too.
    expect(screen.getByRole("button", { name: "Verify" })).toBeVisible();
  });

  it("verifies an unverified entry in place, flipping the badge", async () => {
    signIn(true);
    vi.mocked(getPuzzle).mockResolvedValue(makePuzzle());
    vi.mocked(confirmPuzzle).mockResolvedValue(
      makePuzzle({
        verified: true,
        verified_at: "2026-12-02T10:00:00Z",
        verified_by_user_id: "u1",
      }),
    );

    renderDetail();

    expect(await screen.findByTestId("verified-badge")).toHaveTextContent("Unverified");
    await userEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(confirmPuzzle).toHaveBeenCalledWith("puzzle-1"));
    expect(screen.getByTestId("verified-badge")).toHaveTextContent("Verified");
    expect(screen.queryByRole("button", { name: "Verify" })).toBeNull();
  });

  it("shows no verify button to a superuser once the entry is verified", async () => {
    signIn(true);
    vi.mocked(getPuzzle).mockResolvedValue(
      makePuzzle({ verified: true, verified_at: "2026-12-01T10:00:00Z" }),
    );

    renderDetail();

    expect(await screen.findByTestId("verified-badge")).toHaveTextContent("Verified");
    expect(screen.queryByRole("button", { name: "Verify" })).toBeNull();
  });

  it("surfaces verification failures without leaving the page", async () => {
    signIn(true);
    vi.mocked(getPuzzle).mockResolvedValue(makePuzzle());
    vi.mocked(confirmPuzzle).mockRejectedValue(new ApiError(409, "Puzzle is already verified"));

    renderDetail();

    await userEvent.click(await screen.findByRole("button", { name: "Verify" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Puzzle is already verified",
    );
  });
});

describe("AppShell nav (v1.1)", () => {
  it("adds the Catalog link between Collection and Discover for members", async () => {
    signIn(false);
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

    const catalog = await screen.findByRole("link", { name: "Catalog" });
    expect(catalog).toHaveAttribute("href", "/catalog");

    const collection = screen.getByRole("link", { name: "Collection" });
    const discover = screen.getByRole("link", { name: "Discover" });
    // Header order (spec §7): Collection · Catalog · Discover · Quick Add …
    expect(
      collection.compareDocumentPosition(catalog) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      catalog.compareDocumentPosition(discover) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});
