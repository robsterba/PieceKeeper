import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AuthProvider } from "../src/auth/AuthContext";
import { ThemeProvider } from "../src/theme/ThemeContext";
import { ScanPanel } from "../src/components/ScanPanel";
import type { LookupOut } from "../src/api/catalog";

vi.mock("../src/api/catalog", () => ({
  lookupBarcode: vi.fn(),
  confirmPuzzle: vi.fn(),
  correctPuzzle: vi.fn(),
  flagPuzzle: vi.fn(),
}));

vi.mock("../src/api/workspaces", () => ({
  listWorkspaces: vi.fn().mockResolvedValue([
    { id: "ws-1", name: "Home", is_personal: true, created_at: "2025-12-01T10:00:00Z", role: "owner", member_count: 1 },
  ]),
}));

vi.mock("../src/api/collection", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/collection")>();
  return { ...actual, addItem: vi.fn() };
});

// No camera in jsdom: mock the scanner module and drive decode by hand.
vi.mock("../src/scanner/barcode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/scanner/barcode")>();
  return {
    ...actual,
    barcodeDetectorSupported: vi.fn().mockReturnValue(false),
    openBarcodeScanner: vi.fn().mockResolvedValue({
      start: vi.fn(),
      stop: vi.fn(),
    }),
  };
});

import { lookupBarcode } from "../src/api/catalog";
import { addItem } from "../src/api/collection";
import { openBarcodeScanner } from "../src/scanner/barcode";

const foundLookup: LookupOut = {
  status: "found",
  source: "community",
  confidence: 0.6,
  puzzle: {
    id: "puzzle-9",
    barcode: "4001234567890",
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
};

const notFoundLookup: LookupOut = {
  status: "not_found",
  source: null,
  confidence: 0.0,
  puzzle: null,
};

function renderScan() {
  return render(
    <ThemeProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={["/scan"]}>
          <ScanPanel />
        </MemoryRouter>
      </AuthProvider>
    </ThemeProvider>,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(lookupBarcode).mockReset();
  vi.mocked(addItem).mockReset();
});

describe("ScanPanel", () => {
  it("looks up a typed barcode and shows the fast add path on a match", async () => {
    vi.mocked(lookupBarcode).mockResolvedValue(foundLookup);
    vi.mocked(addItem).mockResolvedValue({ id: "item-9" } as never);
    renderScan();

    await userEvent.type(screen.getByTestId("manual-barcode"), "4001234567890");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));

    expect(await screen.findByText("Found a match")).toBeInTheDocument();
    expect(screen.getByText(/Blossom Bounty/)).toBeInTheDocument();
    expect(vi.mocked(lookupBarcode)).toHaveBeenCalledWith("4001234567890");

    await userEvent.click(screen.getByRole("button", { name: "Add to collection" }));
    await waitFor(() =>
      expect(vi.mocked(addItem)).toHaveBeenCalledWith(
        expect.objectContaining({ puzzle_id: "puzzle-9", status: "unopened" }),
      ),
    );
  });

  it("shows the fast manual path with the barcode attached on not_found", async () => {
    vi.mocked(lookupBarcode).mockResolvedValue(notFoundLookup);
    renderScan();

    await userEvent.type(screen.getByTestId("manual-barcode"), "4111234567899");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));

    expect(await screen.findByText("No match yet")).toBeInTheDocument();
    const manual = screen.getByRole("link", { name: /Add manually with this barcode/ });
    expect(manual).toHaveAttribute(
      "href",
      "/items/new?barcode=4111234567899",
    );
  });

  it("keeps a camera-detected barcode in the manual-add link without typing", async () => {
    // The camera fires the detection callback on its own; nothing is ever
    // typed, so the prefill cannot lean on the manual input's state.
    vi.mocked(lookupBarcode).mockResolvedValue(notFoundLookup);
    vi.mocked(openBarcodeScanner).mockResolvedValueOnce({
      start: async (onBarcode: (barcode: string) => void) => {
        onBarcode("4222233344455");
      },
      stop: vi.fn(),
    });
    renderScan();

    const manual = await screen.findByRole("link", {
      name: /Add manually with this barcode/,
    });
    expect(manual).toHaveAttribute("href", "/items/new?barcode=4222233344455");
    expect(vi.mocked(lookupBarcode)).toHaveBeenCalledWith("4222233344455");
  });

  it("offers a rescan after a miss", async () => {
    vi.mocked(lookupBarcode).mockResolvedValue(notFoundLookup);
    renderScan();

    await userEvent.type(screen.getByTestId("manual-barcode"), "123");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));
    await userEvent.click(await screen.findByRole("button", { name: "Scan something else" }));

    expect(await screen.findByTestId("manual-barcode")).toHaveValue("");
    expect(screen.queryByText("No match yet")).not.toBeInTheDocument();
  });

  it("reopens the camera after Scan something else (Android hang)", async () => {
    // Regression: the camera opened in a once-per-page effect, so the
    // remounted <video> after a rescan never reopened it — the panel hung
    // on "Starting camera…" until a full page reload.
    vi.mocked(lookupBarcode).mockResolvedValue(notFoundLookup);
    // The scanner mock is file-global; count this test's cameras only.
    vi.mocked(openBarcodeScanner).mockClear();
    vi.mocked(openBarcodeScanner)
      // First camera: detects like a real phone.
      .mockResolvedValueOnce({
        start: async (onBarcode: (barcode: string) => void) => {
          onBarcode("4222233344455");
        },
        stop: vi.fn(),
      })
      // Second camera: opens and waits — proves the restart happened.
      .mockResolvedValueOnce({ start: vi.fn(), stop: vi.fn() });
    renderScan();

    await screen.findByText("No match yet");
    expect(vi.mocked(openBarcodeScanner)).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Scan something else" }));

    await waitFor(() =>
      expect(vi.mocked(openBarcodeScanner)).toHaveBeenCalledTimes(2),
    );
    // The fresh camera reached the scanning state, not a stuck loader.
    expect(await screen.findByText("Point at the puzzle box barcode…")).toBeInTheDocument();
  });

  it("surfaces lookup failures without losing the manual form", async () => {
    vi.mocked(lookupBarcode).mockRejectedValue(new Error("offline"));
    renderScan();

    await userEvent.type(screen.getByTestId("manual-barcode"), "777");
    await userEvent.click(screen.getByRole("button", { name: "Look up" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Lookup failed");
    expect(screen.getByTestId("manual-barcode")).toBeInTheDocument();
  });
});
