import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { SharesPanel } from "../src/components/SharesPanel";
import type { AdminShare } from "../src/api/admin";

vi.mock("../src/api/admin", () => ({
  listAdminShares: vi.fn(),
  revokeAdminShare: vi.fn(),
}));

import { listAdminShares, revokeAdminShare } from "../src/api/admin";

function shareFixture(overrides: Partial<AdminShare> = {}): AdminShare {
  return {
    id: "share-1",
    kind: "collection",
    workspace_id: "ws-1",
    workspace_name: "Sterba Collection",
    owner_email: "sam@example.com",
    created_at: "2026-12-01T10:00:00Z",
    revoked_at: null,
    ...overrides,
  };
}

function renderPanel() {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <SharesPanel />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("SharesPanel (admin share links)", () => {
  it("lists every link with kind, owner, and status", async () => {
    vi.mocked(listAdminShares).mockResolvedValue([
      shareFixture(),
      shareFixture({
        id: "share-2",
        kind: "stats",
        workspace_name: "Family Shelf",
        owner_email: null,
        created_at: "2026-12-02T10:00:00Z",
        revoked_at: "2026-12-03T10:00:00Z",
      }),
    ]);
    renderPanel();

    expect(await screen.findByText("Sterba Collection")).toBeVisible();
    expect(screen.getByText("collection", { selector: ".badge" })).toBeVisible();
    expect(screen.getByText("stats", { selector: ".badge" })).toBeVisible();
    expect(screen.getByText(/sam@example\.com/)).toBeVisible();
    // A revoked link whose creator is gone still shows whose workspace it
    // was, with the deleted account standing in for the owner.
    expect(screen.getByText(/deleted account/)).toBeVisible();
    expect(screen.getByText("Live", { selector: ".badge" })).toBeVisible();
    expect(screen.getByText("Revoked", { selector: ".badge" })).toBeVisible();
  });

  it("revokes a live link and mutes the row", async () => {
    vi.mocked(listAdminShares).mockResolvedValue([shareFixture()]);
    vi.mocked(revokeAdminShare).mockResolvedValue(
      shareFixture({ revoked_at: "2026-12-05T10:00:00Z" }),
    );
    const user = userEvent.setup();
    renderPanel();

    await user.click(await screen.findByRole("button", { name: "Revoke" }));

    await waitFor(() => expect(revokeAdminShare).toHaveBeenCalledWith("share-1"));
    const row = (await screen.findByText(/Sterba Collection/)).closest(
      ".admin-user-row",
    );
    expect(row).toHaveClass("admin-row-muted");
    expect(screen.getByText("Revoked", { selector: ".badge" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Revoke" })).not.toBeInTheDocument();
  });

  it("shows the empty state when there are no links", async () => {
    vi.mocked(listAdminShares).mockResolvedValue([]);
    renderPanel();

    expect(await screen.findByText("No share links yet.")).toBeVisible();
  });
});
