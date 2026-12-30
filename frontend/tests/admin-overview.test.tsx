import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { OverviewPanel } from "../src/components/OverviewPanel";
import { ApiError } from "../src/api/client";
import type { AdminOverview } from "../src/api/admin";

vi.mock("../src/api/admin", () => ({
  getAdminOverview: vi.fn(),
}));

import { getAdminOverview } from "../src/api/admin";

function overviewFixture(
  overrides: Partial<AdminOverview> = {},
): AdminOverview {
  return {
    puzzles: 12,
    puzzles_verified: 8,
    puzzles_unverified: 4,
    open_flags: 2,
    accounts: 5,
    accounts_active: 4,
    workspaces: 7,
    items: 20,
    completions: 9,
    completions_last_30_days: 3,
    active_shares: 1,
    top_completed: [
      {
        puzzle_id: "p-1",
        brand: "Ravensburger",
        title: "Blossom Bounty",
        piece_count: 1000,
        count: 4,
      },
      {
        puzzle_id: "p-2",
        brand: "Educa",
        title: "Mouse Bookshop",
        piece_count: 500,
        count: 2,
      },
    ],
    top_owned: [
      {
        puzzle_id: "p-3",
        brand: "Cobble Hill",
        title: "Alpine Dawn",
        piece_count: 750,
        count: 3,
      },
    ],
    ...overrides,
  };
}

function renderPanel() {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <OverviewPanel />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("OverviewPanel (admin overview)", () => {
  it("renders the counts with their splits", async () => {
    vi.mocked(getAdminOverview).mockResolvedValue(overviewFixture());
    renderPanel();

    expect(await screen.findByText("Overview")).toBeVisible();
    expect(screen.getByTestId("stat-puzzles")).toHaveTextContent("12");
    expect(screen.getByTestId("stat-puzzles")).toHaveTextContent(
      /8 verified · 4 unverified/,
    );
    expect(screen.getByTestId("stat-open-flags")).toHaveTextContent("2");
    expect(screen.getByTestId("stat-accounts")).toHaveTextContent(
      /4 active · 1 deactivated/,
    );
    expect(screen.getByTestId("stat-workspaces")).toHaveTextContent("7");
    expect(screen.getByTestId("stat-items")).toHaveTextContent("20");
    expect(screen.getByTestId("stat-completions")).toHaveTextContent(
      /3 in the last 30 days/,
    );
    expect(screen.getByTestId("stat-shares")).toHaveTextContent("1");
  });

  it("renders both top-10 lists as compact rows", async () => {
    vi.mocked(getAdminOverview).mockResolvedValue(overviewFixture());
    renderPanel();

    expect(await screen.findByText("Most completed")).toBeVisible();
    expect(screen.getByText(/Blossom Bounty/)).toBeVisible();
    expect(screen.getByText(/Mouse Bookshop/)).toBeVisible();
    expect(screen.getByText("Most owned")).toBeVisible();
    expect(screen.getByText(/Alpine Dawn/)).toBeVisible();
  });

  it("says so when the lists are empty", async () => {
    vi.mocked(getAdminOverview).mockResolvedValue(
      overviewFixture({ top_completed: [], top_owned: [] }),
    );
    renderPanel();

    expect(await screen.findByText("No completions yet.")).toBeVisible();
    expect(screen.getByText("No owned puzzles yet.")).toBeVisible();
  });

  it("shows the error state when the overview fails to load", async () => {
    vi.mocked(getAdminOverview).mockRejectedValue(
      new ApiError(500, "boom"),
    );
    renderPanel();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /could not load the overview/i,
    );
    expect(screen.queryByText("Most completed")).not.toBeInTheDocument();
  });
});
