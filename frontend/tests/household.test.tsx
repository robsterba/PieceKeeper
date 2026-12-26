import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { AddItemPage } from "../src/pages/AddItemPage";
import { InviteLandingPage } from "../src/pages/InviteLandingPage";
import { SettingsPage } from "../src/pages/SettingsPage";
import { StatsPage } from "../src/pages/StatsPage";
import { ItemCard } from "../src/components/ItemCard";
import type { CollectionItemOut, StatsSummaryOut } from "../src/api/collection";
import type { MemberOut, WorkspaceOut } from "../src/api/workspaces";

vi.mock("../src/api/workspaces", () => ({
  createWorkspace: vi.fn(),
  createWorkspaceInvite: vi.fn(),
  listWorkspaces: vi.fn(),
  listMembers: vi.fn(),
  listSharedWorkspaces: vi.fn(),
  listFellowMembers: vi.fn(),
  acceptInvite: vi.fn(),
  updateMyMembership: vi.fn(),
  leaveWorkspace: vi.fn(),
}));

vi.mock("../src/api/collection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/collection")>();
  return { ...actual, addItem: vi.fn(), fetchStatsSummary: vi.fn() };
});

vi.mock("../src/api/auth", () => ({
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
  updateMe: vi.fn(),
}));

import {
  acceptInvite,
  createWorkspace,
  createWorkspaceInvite,
  leaveWorkspace,
  listFellowMembers,
  listMembers,
  listWorkspaces,
  updateMyMembership,
} from "../src/api/workspaces";
import { addItem, fetchStatsSummary } from "../src/api/collection";
import { updateMe } from "../src/api/auth";

const USER = {
  id: "user-1",
  email: "rob@example.com",
  is_superuser: false,
  is_active: true,
  is_verified: true,
  created_at: "2026-01-01T00:00:00Z",
  display_name: "Rob",
};

const PERSONAL: WorkspaceOut = {
  id: "ws-personal",
  name: "rob",
  is_personal: true,
  created_at: "2026-01-01T00:00:00Z",
  role: "owner",
  member_count: 1,
  share_stats: false,
  is_shared: false,
};

const HOUSEHOLD: WorkspaceOut = {
  id: "ws-home",
  name: "The Puzzle House",
  is_personal: false,
  created_at: "2026-01-02T00:00:00Z",
  role: "owner",
  member_count: 2,
  share_stats: false,
  is_shared: true,
};

const ROB_MEMBER: MemberOut = {
  user_id: "user-1",
  display_name: "Rob",
  email: "rob@example.com",
  role: "owner",
  share_stats: false,
};

const SAM_MEMBER: MemberOut = {
  user_id: "user-2",
  display_name: "Sam",
  email: "sam@example.com",
  role: "member",
  share_stats: true,
};

function seedSession() {
  window.localStorage.setItem("piecekeeper-user", JSON.stringify(USER));
  window.localStorage.setItem(
    "piecekeeper-auth",
    JSON.stringify({ access_token: "a", refresh_token: "r" }),
  );
}

function renderTree(children: React.ReactElement) {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter>{children}</MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

function makeItem(overrides: Partial<CollectionItemOut> = {}): CollectionItemOut {
  return {
    id: "item-1",
    status: "completed",
    borrower: null,
    storage_location: null,
    missing_pieces: 0,
    your_rating: null,
    lent_out_at: null,
    notes: null,
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
    tags: [],
    completions_count: 2,
    household: [],
    workspace_id: "ws-home",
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

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

// ---- The completed-by indicator ---------------------------------------------


describe("CompletedBy (household indicator)", () => {
  it("shows who finished the puzzle, dates only, with You for own rows", () => {
    seedSession();
    renderTree(
      <ItemCard
        item={makeItem({
          household: [
            { user_id: "user-1", display_name: "Rob", last_finished_at: "2026-12-01", completions_count: 1 },
            { user_id: "user-2", display_name: "Sam", last_finished_at: "2026-12-02", completions_count: 1 },
          ],
        })}
      />,
    );
    const indicator = screen.getByTestId("completed-by");
    expect(indicator).toHaveTextContent("Completed by");
    expect(indicator).toHaveTextContent("You");
    expect(indicator).toHaveTextContent("Sam");
    // Dates only — a time never appears in the indicator.
    expect(indicator).not.toHaveTextContent(/pieces\/min|h\d|m\d/);
  });

  it("stays hidden when only the current user has solved it", () => {
    seedSession();
    renderTree(
      <ItemCard
        item={makeItem({
          completions_count: 1,
          household: [
            { user_id: "user-1", display_name: "Rob", last_finished_at: "2026-12-01", completions_count: 1 },
          ],
        })}
      />,
    );
    expect(screen.queryByTestId("completed-by")).toBeNull();
    expect(screen.getByText("Solved 1 time")).toBeVisible();
  });
});

// ---- Settings: household management -------------------------------------------


describe("SettingsPage: household", () => {
  it("creates a household when none exists yet", async () => {
    seedSession();
    const user = userEvent.setup();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL]);
    vi.mocked(createWorkspace).mockResolvedValue(HOUSEHOLD);
    vi.mocked(listMembers).mockResolvedValue([ROB_MEMBER]);

    renderTree(<SettingsPage />);
    await screen.findByTestId("household-name");
    await user.type(screen.getByTestId("household-name"), "The Puzzle House");
    await user.click(screen.getByTestId("create-household"));

    await waitFor(() => expect(createWorkspace).toHaveBeenCalledWith("The Puzzle House"));
    expect(await screen.findByTestId("household-members")).toBeVisible();
  });

  it("lists members, creates a single-use invite link, and toggles sharing", async () => {
    seedSession();
    const user = userEvent.setup();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL, HOUSEHOLD]);
    vi.mocked(listMembers).mockResolvedValue([ROB_MEMBER, SAM_MEMBER]);
    vi.mocked(createWorkspaceInvite).mockResolvedValue({
      id: "invite-1",
      token: "tok-abc123",
      role: "member",
      workspace_id: "ws-home",
      created_at: "2026-01-02T00:00:00Z",
      expires_at: null,
      used_at: null,
    });
    vi.mocked(updateMyMembership).mockResolvedValue({ ...ROB_MEMBER, share_stats: true });

    renderTree(<SettingsPage />);
    const members = await screen.findByTestId("household-members");
    expect(members).toHaveTextContent("Rob");
    expect(members).toHaveTextContent("Sam");

    await user.click(screen.getByRole("button", { name: /create invite link/i }));
    const link = await screen.findByTestId("invite-link");
    expect(link).toHaveTextContent("/invite/tok-abc123");

    // Only the caller's own row carries a toggle; it stays self-service.
    const toggle = screen.getByTestId("share-stats-me").querySelector("input")!;
    await user.click(toggle);
    await waitFor(() => expect(updateMyMembership).toHaveBeenCalledWith("ws-home", true));
  });

  it("leaves a household after a confirmation", async () => {
    seedSession();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL, HOUSEHOLD]);
    vi.mocked(listMembers).mockResolvedValue([ROB_MEMBER]);
    vi.mocked(leaveWorkspace).mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const user = userEvent.setup();

    renderTree(<SettingsPage />);
    await user.click(await screen.findByTestId("leave-household"));

    await waitFor(() => expect(leaveWorkspace).toHaveBeenCalledWith("ws-home"));
    // Back to the create form once the household is gone from the list.
    await waitFor(() => expect(screen.getByTestId("create-household")).toBeVisible());
  });
});

// ---- Reshelve prompt toggle (v0.21) --------------------------------------------


describe("SettingsPage: reshelve prompt", () => {
  it("toggles the after-completion question on and off", async () => {
    seedSession();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL]);
    const user = userEvent.setup();
    renderTree(<SettingsPage />);

    const toggle = await screen.findByTestId("reshelve-toggle");
    expect(toggle).toBeChecked(); // on by default: the prompt is the feature

    await user.click(toggle);
    expect(window.localStorage.getItem("piecekeeper-reshelve-prompt")).toBe("off");
    expect(screen.getByTestId("reshelve-toggle")).not.toBeChecked();

    await user.click(screen.getByTestId("reshelve-toggle"));
    expect(window.localStorage.getItem("piecekeeper-reshelve-prompt")).toBe("on");
  });
});

// ---- The invite join flow ------------------------------------------------------


describe("InviteLandingPage", () => {
  function renderAt(path: string) {
    return render(
      <ThemeProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/invite/:token" element={<InviteLandingPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </ThemeProvider>,
    );
  }

  it("logged-out visitors choose between registering with the token and logging in", () => {
    const { container } = renderAt("/invite/tok-abc123");
    const register = screen.getByRole("link", { name: /create an account/i });
    expect(register).toHaveAttribute("href", "/register?token=tok-abc123");
    const login = screen.getByRole("link", { name: /log in$/i });
    expect(login).toHaveAttribute("href", "/login?next=%2Finvite%2Ftok-abc123");
    expect(container).toHaveTextContent(/shared household collection/i);
  });

  it("logged-in users accept in place and land in the household", async () => {
    seedSession();
    vi.mocked(acceptInvite).mockResolvedValue(HOUSEHOLD);
    const user = userEvent.setup();

    renderAt("/invite/tok-abc123");
    await user.click(screen.getByRole("button", { name: /join household/i }));

    expect(await screen.findByTestId("invite-joined")).toHaveTextContent("The Puzzle House");
    expect(acceptInvite).toHaveBeenCalledWith("tok-abc123");
  });
});

// ---- Adding to a household shelf -----------------------------------------------


describe("AddItemPage: add-to picker", () => {
  it("offers both shelves, defaults to the household, and sends workspace_id", async () => {
    seedSession();
    const user = userEvent.setup();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL, HOUSEHOLD]);
    vi.mocked(addItem).mockResolvedValue(makeItem());

    renderTree(<AddItemPage />);
    const select = await screen.findByTestId("add-to");
    expect(select).toHaveValue("ws-home"); // household beats the personal shelf

    await user.type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await user.type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await user.type(screen.getByLabelText(/^pieces \*/i), "1000");
    await user.click(screen.getByRole("button", { name: /add to collection/i }));

    await waitFor(() =>
      expect(addItem).toHaveBeenCalledWith(
        expect.objectContaining({ workspace_id: "ws-home" }),
      ),
    );
  });

  it("never offers shelves the user was merely invited into (someone else's personal workspace is not a household)", async () => {
    seedSession();
    vi.mocked(listWorkspaces).mockResolvedValue([
      PERSONAL,
      // Joined via an admin invite: viewer-relative is_personal=false,
      // but model-level is_shared=false — not a household.
      {
        id: "ws-admin",
        name: "e2e-admin",
        is_personal: false,
        created_at: "2026-01-01T00:00:00Z",
        role: "member",
        member_count: 11,
        share_stats: false,
        is_shared: false,
      },
    ]);
    vi.mocked(addItem).mockResolvedValue(makeItem());

    renderTree(<AddItemPage />);
    // Workspaces settle; no picker appears and no workspace_id is sent.
    await waitFor(() => expect(listWorkspaces).toHaveBeenCalled());
    await userEvent.setup();
    await expect(screen.queryByTestId("add-to")).toBeNull();

    await userEvent.setup().type(screen.getByLabelText(/^brand \*/i), "Ravensburger");
    await userEvent.setup().type(screen.getByLabelText(/^title \*/i), "Blossom Bounty");
    await userEvent.setup().type(screen.getByLabelText(/^pieces \*/i), "1000");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: /add to collection/i }));

    await waitFor(() =>
      expect(addItem).toHaveBeenCalledWith(
        // Falls back to the user's own shelf, never the admin's.
        expect.objectContaining({ workspace_id: "ws-personal" }),
      ),
    );
  });
});

// ---- Stats member chips ---------------------------------------------------------


describe("StatsPage: member view", () => {
  const summary: StatsSummaryOut = {
    completions: 3,
    total_pieces: 3000,
    total_active_seconds: 10800,
    pieces_per_minute: 16.7,
    by_bucket: [{ label: "1000", completions: 3, total_pieces: 3000, total_active_seconds: 10800, pieces_per_minute: 16.7 }],
  };

  it("switches to a member's shared stats from the chips", async () => {
    seedSession();
    const user = userEvent.setup();
    vi.mocked(listFellowMembers).mockResolvedValue([
      ROB_MEMBER,
      { ...SAM_MEMBER, share_stats: true },
      { user_id: "user-3", display_name: "Alex", email: "alex@example.com", role: "member", share_stats: false },
    ]);
    vi.mocked(fetchStatsSummary).mockResolvedValue(summary);

    renderTree(<StatsPage />);
    const chips = await screen.findByTestId("member-picker");
    expect(chips).toHaveTextContent("Sam");
    expect(chips).toHaveTextContent("Alex");

    // Alex keeps stats private: the chip is disabled, Sam's opens the view.
    expect(screen.getByRole("button", { name: "Alex" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Sam" }));

    await waitFor(() => expect(fetchStatsSummary).toHaveBeenCalledWith("user-2"));
    // "You" switches back to the own view.
    await user.click(screen.getByRole("button", { name: "You" }));
    await waitFor(() => expect(fetchStatsSummary).toHaveBeenCalledWith(undefined));
  });
});

// ---- Member check colors (v0.20) --------------------------------------------


describe("member check colors", () => {
  it("leads each completed-by name with the member's color dot", () => {
    seedSession();
    renderTree(
      <ItemCard
        item={makeItem({
          household: [
            { user_id: "user-1", display_name: "Rob", last_finished_at: "2026-12-01", completions_count: 1, color: "blue" },
            { user_id: "user-2", display_name: "Sam", last_finished_at: "2026-12-02", completions_count: 1, color: "purple" },
          ],
        })}
      />,
    );
    const dots = screen
      .getAllByTestId("completed-by")
      .flatMap((node) => Array.from(node.querySelectorAll(".member-dot")));
    expect(dots).toHaveLength(2);
    expect(dots[0]).toHaveStyle({ background: "var(--member-blue)" });
    expect(dots[1]).toHaveStyle({ background: "var(--member-purple)" });
  });

  it("picks a check color in Settings and saves it with the profile", async () => {
    seedSession();
    const user = userEvent.setup();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL]);
    vi.mocked(updateMe).mockResolvedValue({ ...USER, color: "purple" } as never);

    renderTree(<SettingsPage />);
    const picker = await screen.findByRole("radiogroup", { name: "Check color" });
    expect(screen.getByTestId("color-blue")).toHaveAttribute("aria-checked", "false");

    // The harness renders without the app's Protected gate, so the name
    // state seeds before the session arrives — type it like the user would.
    await user.type(screen.getByTestId("display-name"), "Rob");
    await user.click(screen.getByTestId("color-purple"));
    expect(screen.getByTestId("color-purple")).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("button", { name: "Save profile" }));

    await waitFor(() =>
      expect(updateMe).toHaveBeenCalledWith({ display_name: "Rob", color: "purple" }),
    );
    expect(picker).toBeVisible();
  });

  it("shows each member's color dot in the household card", async () => {
    seedSession();
    vi.mocked(listWorkspaces).mockResolvedValue([PERSONAL, HOUSEHOLD]);
    vi.mocked(listMembers).mockResolvedValue([
      { ...ROB_MEMBER, color: "blue" },
      { ...SAM_MEMBER, color: null },
    ]);

    renderTree(<SettingsPage />);
    const members = await screen.findByTestId("household-members");
    const dots = Array.from(members.querySelectorAll(".member-dot"));
    expect(dots).toHaveLength(2);
    expect(dots[0]).toHaveStyle({ background: "var(--member-blue)" });
    expect(dots[1]).toHaveStyle({ background: "var(--success-strong)" });
  });
});
