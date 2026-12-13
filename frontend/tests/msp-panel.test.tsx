import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ThemeProvider } from "../src/theme/ThemeContext";
import { MspPanel } from "../src/components/MspPanel";
import type { MspPreview, MspResultRow, MspStatus } from "../src/api/msp";
import type { WorkspaceOut } from "../src/api/workspaces";

vi.mock("../src/api/workspaces", () => ({
  listWorkspaces: vi.fn(),
}));

vi.mock("../src/api/msp", () => ({
  getMspStatus: vi.fn(),
  saveMspToken: vi.fn(),
  deleteMspToken: vi.fn(),
  previewMspResults: vi.fn(),
  importMspResults: vi.fn(),
}));

import {
  deleteMspToken,
  getMspStatus,
  importMspResults,
  previewMspResults,
  saveMspToken,
} from "../src/api/msp";
import { listWorkspaces } from "../src/api/workspaces";

const UNLINKED: MspStatus = {
  linked: false,
  token_masked: null,
  account_name: null,
  imported_completions: 0,
  last_import_at: null,
};

const LINKED: MspStatus = {
  linked: true,
  token_masked: "msp_pat_…1234",
  account_name: "Fixture Puzzler",
  imported_completions: 0,
  last_import_at: null,
};

const WORKSPACES = [
  { id: "ws-1", name: "Personal", is_personal: true, is_shared: false, role: "owner", member_count: 1 },
] as unknown as WorkspaceOut[];

function row(overrides: Partial<MspResultRow>): MspResultRow {
  const base: MspResultRow = {
    time_id: "t1",
    type: "solo",
    puzzle_name: "Cobblestone Harbor",
    manufacturer_name: "Ravensburger",
    pieces_count: 1000,
    time_seconds: 3600,
    finished_at: "2026-01-10",
    date_precision: "day",
    comment: null,
    team_name: null,
    image_url: null,
    importable: true,
    reason: null,
    already_imported: false,
    in_collection: false,
  };
  return { ...base, ...overrides };
}

function renderPanel() {
  return render(
    <ThemeProvider>
      <MemoryRouter>
        <MspPanel />
      </MemoryRouter>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(getMspStatus).mockReset().mockResolvedValue(UNLINKED);
  vi.mocked(saveMspToken).mockReset();
  vi.mocked(deleteMspToken).mockReset();
  vi.mocked(previewMspResults).mockReset();
  vi.mocked(importMspResults).mockReset();
  vi.mocked(listWorkspaces).mockReset().mockResolvedValue(WORKSPACES);
});

describe("MspPanel", () => {
  it("shows the link form when unlinked and links with the pasted token", async () => {
    vi.mocked(saveMspToken).mockResolvedValue(LINKED);
    renderPanel();

    const input = await screen.findByTestId("msp-token-input");
    expect(screen.queryByTestId("msp-preview")).toBeNull();

    fireEvent.change(input, { target: { value: "msp_pat_good" } });
    fireEvent.click(screen.getByTestId("msp-link"));

    await waitFor(() => expect(saveMspToken).toHaveBeenCalledWith("msp_pat_good"));
    expect(await screen.findByTestId("msp-linked-as")).toHaveTextContent(
      "Fixture Puzzler",
    );
  });

  it("surfaces a rejected token without linking", async () => {
    const { ApiError } = await import("../src/api/client");
    vi.mocked(saveMspToken).mockRejectedValue(
      new ApiError(400, "MySpeedPuzzling rejected that token"),
    );
    renderPanel();

    const input = await screen.findByTestId("msp-token-input");
    fireEvent.change(input, { target: { value: "msp_pat_bad" } });
    fireEvent.click(screen.getByTestId("msp-link"));

    expect(await screen.findByRole("alert")).toHaveTextContent(/rejected/i);
    expect(screen.queryByTestId("msp-linked-as")).toBeNull();
  });

  it("previews, greys out non-importable rows, and imports the selection", async () => {
    vi.mocked(getMspStatus).mockResolvedValue(LINKED);
    const preview: MspPreview = {
      account_name: "Fixture Puzzler",
      workspace_id: "ws-1",
      rows: [
        row({}),
        row({
          time_id: "t-unfinished",
          puzzle_name: "Jumbo Challenge",
          time_seconds: null,
          importable: false,
          reason: "unfinished competition round",
        }),
        row({
          time_id: "t-done",
          puzzle_name: "Already Here",
          already_imported: true,
          in_collection: true,
        }),
      ],
      total: 3,
      importable: 1,
      already_imported: 1,
      skipped: 1,
    };
    vi.mocked(previewMspResults).mockResolvedValue(preview);
    vi.mocked(importMspResults).mockResolvedValue({
      imported: 1,
      skipped_already_imported: 0,
      created_puzzles: 1,
      created_items: 1,
      skipped: [],
    });
    renderPanel();

    await screen.findByTestId("msp-linked-as");
    fireEvent.click(screen.getByTestId("msp-load-results"));

    expect(await screen.findByTestId("msp-preview")).toBeVisible();
    expect(screen.getByText("unfinished competition round")).toBeVisible();
    expect(screen.getByText("Already imported")).toBeVisible();
    expect(screen.getByTestId("msp-import")).toHaveTextContent(/Import selected \(1\)/);

    fireEvent.click(screen.getByTestId("msp-import"));
    await waitFor(() =>
      expect(importMspResults).toHaveBeenCalledWith(["t1"], "speed", "ws-1"),
    );
    expect(await screen.findByRole("status")).toHaveTextContent(/Imported 1 completion/);
  });

  it("keeps the import button disabled with nothing selected", async () => {
    vi.mocked(getMspStatus).mockResolvedValue(LINKED);
    const preview: MspPreview = {
      account_name: "Fixture Puzzler",
      workspace_id: "ws-1",
      rows: [row({ time_id: "t-done", already_imported: true })],
      total: 1,
      importable: 0,
      already_imported: 1,
      skipped: 0,
    };
    vi.mocked(previewMspResults).mockResolvedValue(preview);
    renderPanel();

    await screen.findByTestId("msp-linked-as");
    fireEvent.click(screen.getByTestId("msp-load-results"));

    await waitFor(() => expect(screen.getByTestId("msp-import")).toBeDisabled());
    expect(importMspResults).not.toHaveBeenCalled();
  });
});
