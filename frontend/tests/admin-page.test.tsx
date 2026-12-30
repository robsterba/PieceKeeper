import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { AdminPage } from "../src/pages/AdminPage";
import { ApiError } from "../src/api/client";
import type {
  AdminOverview,
  AdminUser,
  AdminUserDetail,
} from "../src/api/admin";

vi.mock("../src/api/admin", () => ({
  getAdminOverview: vi.fn(),
  listAdminUsers: vi.fn(),
  getAdminUser: vi.fn(),
  setAdminFlag: vi.fn(),
  updateAccount: vi.fn(),
  resetAccountPassword: vi.fn(),
  listAdminShares: vi.fn(),
  revokeAdminShare: vi.fn(),
  getIntegrations: vi.fn(),
  probeIntegrations: vi.fn(),
}));

vi.mock("../src/api/feedback", () => ({
  listFeedback: vi.fn().mockResolvedValue([]),
  deleteFeedback: vi.fn(),
}));

vi.mock("../src/api/catalog", () => ({
  listFlags: vi.fn().mockResolvedValue([]),
  listDuplicates: vi.fn().mockResolvedValue([]),
  dismissFlag: vi.fn(),
  mergePuzzle: vi.fn(),
  resolveFlag: vi.fn(),
  searchPuzzles: vi.fn().mockResolvedValue({ items: [], total: 0 }),
  confirmPuzzle: vi.fn(),
  listPuzzleCollections: vi.fn().mockResolvedValue([]),
}));

vi.mock("../src/api/workspaces", () => ({
  listWorkspaces: vi.fn().mockResolvedValue([]),
  createWorkspace: vi.fn(),
  listMembers: vi.fn(),
  listSharedWorkspaces: vi.fn(),
  createWorkspaceInvite: vi.fn(),
  acceptInvite: vi.fn(),
  updateMyMembership: vi.fn(),
  leaveWorkspace: vi.fn(),
}));

import {
  getAdminOverview,
  getIntegrations,
  getAdminUser,
  listAdminShares,
  listAdminUsers,
  resetAccountPassword,
  setAdminFlag,
  updateAccount,
} from "../src/api/admin";

const ADMIN_ID = "11111111-1111-1111-1111-111111111111";
const USER_ID = "22222222-2222-2222-2222-222222222222";

function account(overrides: Partial<AdminUser> = {}): AdminUser {
  return {
    id: USER_ID,
    email: "sam@example.com",
    display_name: "Sam",
    is_superuser: false,
    is_active: true,
    created_at: "2026-12-01T10:00:00Z",
    ...overrides,
  };
}

function detailFixture(): AdminUserDetail {
  return {
    ...account(),
    memberships: [
      {
        workspace_id: "ws-1",
        workspace_name: "Sam's Collection",
        role: "owner",
        is_personal: true,
      },
      {
        workspace_id: "ws-2",
        workspace_name: "Admin's Shelf",
        role: "member",
        is_personal: false,
      },
    ],
    items: 3,
    completions: 2,
  };
}

function overviewFixture(): AdminOverview {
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
    ],
    top_owned: [],
  };
}

// Superuser session: the accounts section reads the signed-in admin.
vi.mock("../src/auth/AuthContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/auth/AuthContext")>();
  return {
    ...actual,
    useAuth: vi.fn().mockReturnValue({
      user: {
        id: "11111111-1111-1111-1111-111111111111",
        email: "admin@example.com",
        is_superuser: true,
        is_active: true,
        is_verified: true,
        created_at: "2026-01-01T00:00:00Z",
        display_name: "Admin",
      },
      ready: true,
    }),
  };
});

function renderAdmin(initialEntry = "/admin") {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <AdminPage />
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getIntegrations).mockResolvedValue({
    providers: [],
    sidecar: { configured: false, error: null },
    worker: {
      alive: false,
      last_heartbeat_age_seconds: null,
      todo: 0,
      doing: 0,
      failed: 0,
      oldest_todo_age_seconds: null,
      error: null,
    },
    enrichment: { cached_lookups: 0, found: 0, by_provider: {}, last_completed_at: null },
  });
  vi.mocked(getAdminOverview).mockResolvedValue(overviewFixture());
  vi.mocked(listAdminShares).mockResolvedValue([]);
  vi.mocked(listAdminUsers).mockResolvedValue({
    items: [
      account({ id: ADMIN_ID, email: "admin@example.com", display_name: "Admin", is_superuser: true }),
      account(),
    ],
    total: 2,
  });
});

describe("AdminPage: tabs", () => {
  it("opens on the overview tab by default", async () => {
    renderAdmin();

    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Most completed")).toBeVisible();
    // Only the active tab's panel mounts.
    expect(screen.queryByRole("heading", { name: "Accounts" })).toBeNull();
  });

  it("switches panels on tab click", async () => {
    const user = userEvent.setup();
    renderAdmin();

    await user.click(screen.getByRole("tab", { name: "Accounts" }));

    expect(await screen.findByText(/sam@example\.com/)).toBeVisible();
    expect(screen.queryByText("Most completed")).toBeNull();
    expect(screen.getByRole("tab", { name: "Accounts" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("deep-links through ?tab= for refresh and bookmarks", async () => {
    renderAdmin("/admin?tab=shares");

    expect(await screen.findByText("No share links yet.")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Shares" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("falls back to overview for an unknown tab id", () => {
    renderAdmin("/admin?tab=nonsense");

    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("moves between tabs with the arrow keys", async () => {
    const user = userEvent.setup();
    renderAdmin();

    const tabs = screen.getAllByRole("tab");
    tabs[0].focus();
    await user.keyboard("{ArrowRight}");

    expect(screen.getByRole("tab", { name: "Catalog" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Feedback" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

describe("AdminPage: accounts", () => {
  it("lists every account with its admin badge", async () => {
    renderAdmin("/admin?tab=accounts");

    expect(await screen.findByText(/sam@example\.com/)).toBeVisible();
    expect(screen.getByText("Admin", { selector: ".badge" })).toBeVisible();
    expect(screen.getByText("User", { selector: ".badge" })).toBeVisible();
  });

  it("promotes and demotes with one tap", async () => {
    vi.mocked(setAdminFlag).mockResolvedValue(account({ is_superuser: true }));
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Make admin" }));

    await waitFor(() => expect(setAdminFlag).toHaveBeenCalledWith(USER_ID, true));
    expect(
      await screen.findByRole("button", { name: "Revoke admin" }),
    ).toBeVisible();
  });

  it("shows no toggle on the signed-in admin's own row", async () => {
    renderAdmin("/admin?tab=accounts");

    await screen.findByText(/admin@example\.com/);
    // The admin row carries no button; only Sam's row does.
    expect(screen.getAllByRole("button", { name: /admin/i })).toHaveLength(1);
    // The backend refuses self-deactivation and self password resets too.
    expect(screen.getAllByRole("button", { name: "Deactivate" })).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Reset password" }),
    ).toHaveLength(1);
  });

  it("translates the backend guards into plain words", async () => {
    vi.mocked(setAdminFlag).mockRejectedValue(
      new ApiError(403, "ADMIN_LAST_SUPERUSER"),
    );
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Make admin" }));

    expect(
      await screen.findByText(/promote someone else first/i),
    ).toBeVisible();
  });
});

describe("AdminPage: accounts v1.1", () => {
  it("narrows the list by email substring on submit", async () => {
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await screen.findByText(/sam@example\.com/);
    await user.type(screen.getByLabelText("Search accounts by email"), "admin");
    await user.click(screen.getByRole("button", { name: "Search" }));

    // A new search restarts from the first page.
    await waitFor(() =>
      expect(listAdminUsers).toHaveBeenLastCalledWith("admin", {
        limit: 50,
        offset: 0,
      }),
    );
  });

  it("pages through a large membership without losing anyone", async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({
      items: [account()],
      total: 120,
    });
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await screen.findByText(/sam@example\.com/);
    const pager = screen.getByText(/1–50 of 120/);
    expect(pager).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Next ›" }));

    await waitFor(() =>
      expect(listAdminUsers).toHaveBeenLastCalledWith(undefined, {
        limit: 50,
        offset: 50,
      }),
    );
    await expect(
      screen.getByRole("button", { name: "‹ Prev" }),
    ).toBeEnabled();
  });

  it("hides the pager when the membership fits one page", async () => {
    renderAdmin("/admin?tab=accounts");

    // The beforeEach fixture totals two accounts — no pager, no buttons.
    await screen.findByText(/sam@example\.com/);
    expect(screen.queryByRole("button", { name: "Next ›" })).toBeNull();
    expect(screen.queryByRole("button", { name: "‹ Prev" })).toBeNull();
  });

  it("expands a row into memberships and activity counts", async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ items: [account()], total: 1 });
    vi.mocked(getAdminUser).mockResolvedValue(detailFixture());
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Details" }));

    expect(await screen.findByText(/Sam's Collection/)).toBeVisible();
    expect(screen.getByText(/Admin's Shelf · member/)).toBeVisible();
    expect(screen.getByText("Personal", { selector: ".badge" })).toBeVisible();
    expect(screen.getByText(/3 items · 2 completions/)).toBeVisible();
    expect(getAdminUser).toHaveBeenCalledWith(USER_ID);
  });

  it("deactivates an account, mutes the row, and reactivates it", async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ items: [account()], total: 1 });
    vi.mocked(updateAccount).mockImplementation(async (_id, body) =>
      account({ is_active: body.is_active ?? true }),
    );
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Deactivate" }));

    await waitFor(() =>
      expect(updateAccount).toHaveBeenCalledWith(USER_ID, { is_active: false }),
    );
    const row = (await screen.findByText(/sam@example\.com/)).closest(
      ".admin-user-row",
    );
    expect(row).toHaveClass("admin-row-muted");
    expect(screen.getByText("Deactivated", { selector: ".badge" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Reactivate" }));

    await waitFor(() =>
      expect(updateAccount).toHaveBeenCalledWith(USER_ID, { is_active: true }),
    );
    expect(
      (screen.getByText(/sam@example\.com/)).closest(".admin-user-row"),
    ).not.toHaveClass("admin-row-muted");
  });

  it("resets a password from the dialog and says the sessions are revoked", async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ items: [account()], total: 1 });
    vi.mocked(resetAccountPassword).mockResolvedValue(account());
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Reset password" }));

    const dialog = await screen.findByRole("dialog");
    await user.type(within(dialog).getByLabelText("New password"), "fresh-secret-1");
    await user.click(within(dialog).getByRole("button", { name: "Reset password" }));

    await waitFor(() =>
      expect(resetAccountPassword).toHaveBeenCalledWith(USER_ID, "fresh-secret-1"),
    );
    expect(await screen.findByText(/revoked/i)).toBeVisible();
  });

  it("translates the self-deactivation guard", async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ items: [account()], total: 1 });
    vi.mocked(updateAccount).mockRejectedValue(
      new ApiError(403, "ADMIN_SELF_DEACTIVATION"),
    );
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Deactivate" }));

    expect(
      await screen.findByText(/cannot deactivate your own account/i),
    ).toBeVisible();
  });

  it("fixes a display name inline", async () => {
    vi.mocked(listAdminUsers).mockResolvedValue({ items: [account()], total: 1 });
    vi.mocked(getAdminUser).mockResolvedValue(detailFixture());
    vi.mocked(updateAccount).mockResolvedValue(account({ display_name: "Samantha" }));
    const user = userEvent.setup();
    renderAdmin("/admin?tab=accounts");

    await user.click(await screen.findByRole("button", { name: "Details" }));
    await user.click(await screen.findByRole("button", { name: "Fix display name" }));
    const input = screen.getByLabelText("Display name");
    await user.clear(input);
    await user.type(input, "Samantha");
    await user.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() =>
      expect(updateAccount).toHaveBeenCalledWith(USER_ID, {
        display_name: "Samantha",
      }),
    );
    expect(await screen.findByText("Samantha")).toBeVisible();
  });
});
