import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { ModerationPanel } from "../src/components/ModerationPanel";
import type {
  DuplicateGroupOut,
  FlagListOut,
  PuzzleOut,
  PuzzleSearchOut,
} from "../src/api/catalog";

vi.mock("../src/api/catalog", () => ({
  listFlags: vi.fn(),
  dismissFlag: vi.fn(),
  listDuplicates: vi.fn(),
  mergePuzzle: vi.fn(),
  searchPuzzles: vi.fn(),
  correctPuzzle: vi.fn(),
  uploadPuzzleImage: vi.fn(),
  confirmPuzzle: vi.fn(),
  listPuzzleCollections: vi.fn(),
}));

import {
  confirmPuzzle,
  correctPuzzle,
  dismissFlag,
  listDuplicates,
  listFlags,
  listPuzzleCollections,
  mergePuzzle,
  searchPuzzles,
  uploadPuzzleImage,
} from "../src/api/catalog";

function flagFixture(): FlagListOut {
  return {
    flag: {
      id: "flag-1",
      puzzle_id: "puzzle-1",
      reason: "Wrong piece count on the box",
      created_at: "2025-12-02T10:00:00Z",
    },
    puzzle: {
      id: "puzzle-1",
      barcode: "4001234567890",
      brand: "Ravensburger",
      title: "Blossom Bounty",
      piece_count: 1000,
      artist: null,
      dimensions: null,
      image_url: null,
      source: "user",
      verified: true,
      verified_at: "2025-12-01T10:00:00Z",
      verified_by_user_id: "user-2",
      workspace_id: "ws-9",
    },
  };
}

function groupFixture(): DuplicateGroupOut {
  const base = {
    brand: "Educa",
    title: "Mouse Bookshop",
    piece_count: 500,
    artist: null,
    dimensions: null,
    image_url: null,
    source: "user",
    verified: false,
    verified_at: null,
    verified_by_user_id: null,
    workspace_id: null,
  };
  return {
    brand: "Educa",
    title: "Mouse Bookshop",
    piece_count: 500,
    puzzles: [
      { ...base, id: "puzzle-keep", barcode: null },
      { ...base, id: "puzzle-dup", barcode: "841234567890" },
    ],
  };
}

function puzzleFixture(overrides: Partial<PuzzleOut> = {}): PuzzleOut {
  return {
    id: "p-1",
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
    ...overrides,
  };
}

function searchFixture(items: PuzzleOut[], total = items.length): PuzzleSearchOut {
  return { items, total };
}

beforeEach(() => {
  vi.mocked(listFlags).mockReset();
  vi.mocked(dismissFlag).mockReset();
  vi.mocked(listDuplicates).mockReset();
  vi.mocked(mergePuzzle).mockReset();
  vi.mocked(searchPuzzles)
    .mockReset()
    .mockResolvedValue(searchFixture([]));
  vi.mocked(correctPuzzle).mockReset();
  vi.mocked(uploadPuzzleImage).mockReset();
  vi.mocked(confirmPuzzle).mockReset();
  vi.mocked(listPuzzleCollections).mockReset();
});

function renderPanel() {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <ModerationPanel />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

describe("ModerationPanel (superuser triage)", () => {
  it("lists flagged entries and dismisses them", async () => {
    vi.mocked(listFlags).mockResolvedValue([flagFixture()]);
    vi.mocked(listDuplicates).mockResolvedValue([]);
    vi.mocked(dismissFlag).mockResolvedValue(undefined);
    renderPanel();

    expect(await screen.findByText("Wrong piece count on the box")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));

    await waitFor(() => expect(dismissFlag).toHaveBeenCalledWith("flag-1"));
    await waitFor(() => expect(listFlags).toHaveBeenCalledTimes(2));
  });

  it("lists duplicate groups and merges into the first entry", async () => {
    vi.mocked(listFlags).mockResolvedValue([]);
    vi.mocked(listDuplicates).mockResolvedValue([groupFixture()]);
    vi.mocked(mergePuzzle).mockResolvedValue(groupFixture().puzzles[0]);
    renderPanel();

    expect(await screen.findByText(/Duplicate catalog entries/)).toBeVisible();
    expect(screen.getByText(/\(841234567890\)/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Merge" }));

    await waitFor(() =>
      expect(mergePuzzle).toHaveBeenCalledWith("puzzle-dup", "puzzle-keep"),
    );
  });

  it("shows empty states", async () => {
    vi.mocked(listFlags).mockResolvedValue([]);
    vi.mocked(listDuplicates).mockResolvedValue([]);
    renderPanel();

    expect(await screen.findByText("No open flags.")).toBeVisible();
    expect(screen.getByText("No duplicates found.")).toBeVisible();
  });
});

describe("ModerationPanel catalog management (v0.11.0)", () => {
  it("queues unverified entries by default and verifies in place", async () => {
    vi.mocked(listFlags).mockResolvedValue([]);
    vi.mocked(listDuplicates).mockResolvedValue([]);
    const pending = puzzleFixture({ id: "p-pending", title: "Blossom Bounty" });
    vi.mocked(searchPuzzles).mockResolvedValue(searchFixture([pending], 137));
    vi.mocked(confirmPuzzle).mockResolvedValue({ ...pending, verified: true });
    renderPanel();

    await screen.findByText(/Blossom Bounty/);
    expect(vi.mocked(searchPuzzles)).toHaveBeenCalledWith("", {
      limit: 50,
      offset: 0,
      verified: false,
    });
    expect(screen.getByText("137 unverified")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Verify" }));

    await waitFor(() => expect(confirmPuzzle).toHaveBeenCalledWith("p-pending"));
    await waitFor(() =>
      expect(screen.queryByText(/Blossom Bounty/)).not.toBeInTheDocument(),
    );
    expect(screen.getByText("136 unverified")).toBeInTheDocument();
  });

  it("the All toggle reaches verified entries and pages through them", async () => {
    vi.mocked(listFlags).mockResolvedValue([]);
    vi.mocked(listDuplicates).mockResolvedValue([]);
    const queueItem = puzzleFixture({ id: "p-q", title: "Queue Me" });
    const verifiedItem = puzzleFixture({
      id: "p-v",
      title: "Alpine Dawn",
      verified: true,
    });
    vi.mocked(searchPuzzles).mockImplementation(async (_q, options) =>
      options?.verified === false
        ? searchFixture([queueItem], 5)
        : searchFixture([queueItem, verifiedItem], 120),
    );
    renderPanel();

    await screen.findByText(/Queue Me/);
    expect(screen.queryByText(/Alpine Dawn/)).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("filter-all"));

    await screen.findByText(/Alpine Dawn/);
    expect(vi.mocked(searchPuzzles)).toHaveBeenCalledWith("", {
      limit: 50,
      offset: 0,
      verified: undefined,
    });
    expect(screen.getByText("120 entries")).toBeInTheDocument();
    expect(screen.getByText("1–2 of 120")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Next/ }));

    await waitFor(() =>
      expect(vi.mocked(searchPuzzles)).toHaveBeenCalledWith("", {
        limit: 50,
        offset: 50,
        verified: undefined,
      }),
    );
  });

  it("expanding a row lists the collections that use the entry", async () => {
    vi.mocked(listFlags).mockResolvedValue([]);
    vi.mocked(listDuplicates).mockResolvedValue([]);
    const entry = puzzleFixture({ id: "p-1" });
    vi.mocked(searchPuzzles).mockResolvedValue(searchFixture([entry]));
    vi.mocked(listPuzzleCollections).mockResolvedValue([
      {
        workspace_id: "ws-1",
        workspace_name: "Sterba Collection",
        is_personal: true,
        item_count: 2,
      },
      {
        workspace_id: "ws-2",
        workspace_name: "Family Shelf",
        is_personal: false,
        item_count: 1,
      },
    ]);
    renderPanel();

    await screen.findByText(/Blossom Bounty/);
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));

    await screen.findByText(/Sterba Collection/);
    expect(screen.getByText(/2 items/)).toBeInTheDocument();
    expect(screen.getByText(/Family Shelf/)).toBeInTheDocument();
    expect(listPuzzleCollections).toHaveBeenCalledWith("p-1");
  });
});
