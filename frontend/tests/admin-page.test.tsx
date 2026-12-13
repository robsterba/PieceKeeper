import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { AdminPage } from "../src/pages/AdminPage";
import { ApiError } from "../src/api/client";
import type { AdminUser } from "../src/api/admin";

vi.mock("../src/api/admin", () => ({
  listAdminUsers: vi.fn(),
  setAdminFlag: vi.fn(),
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
  getIntegrations,
  listAdminUsers,
  setAdminFlag,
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

function renderAdmin() {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter>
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
  vi.mocked(listAdminUsers).mockResolvedValue([
    account({ id: ADMIN_ID, email: "admin@example.com", display_name: "Admin", is_superuser: true }),
    account(),
  ]);
});

describe("AdminPage: accounts", () => {
  it("lists every account with its admin badge", async () => {
    renderAdmin();

    expect(await screen.findByText(/sam@example\.com/)).toBeVisible();
    expect(screen.getByText("Admin", { selector: ".badge" })).toBeVisible();
    expect(screen.getByText("User", { selector: ".badge" })).toBeVisible();
  });

  it("promotes and demotes with one tap", async () => {
    vi.mocked(setAdminFlag).mockResolvedValue(account({ is_superuser: true }));
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole("button", { name: "Make admin" }));

    await waitFor(() => expect(setAdminFlag).toHaveBeenCalledWith(USER_ID, true));
    expect(
      await screen.findByRole("button", { name: "Revoke admin" }),
    ).toBeVisible();
  });

  it("shows no toggle on the signed-in admin's own row", async () => {
    renderAdmin();

    await screen.findByText(/admin@example\.com/);
    // The admin row carries no button; only Sam's row does.
    expect(screen.getAllByRole("button", { name: /admin/i })).toHaveLength(1);
  });

  it("translates the backend guards into plain words", async () => {
    vi.mocked(setAdminFlag).mockRejectedValue(
      new ApiError(403, "ADMIN_LAST_SUPERUSER"),
    );
    const user = userEvent.setup();
    renderAdmin();

    await user.click(await screen.findByRole("button", { name: "Make admin" }));

    expect(
      await screen.findByText(/promote someone else first/i),
    ).toBeVisible();
  });
});
