import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PuzzleImage } from "../src/components/PuzzleImage";
import type { PuzzleOut } from "../src/api/catalog";

vi.mock("../src/api/catalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/api/catalog")>();
  return { ...actual, mirrorPuzzleImage: vi.fn() };
});

import { mirrorPuzzleImage } from "../src/api/catalog";

const mocked = vi.mocked(mirrorPuzzleImage);

function puzzle(overrides: Record<string, unknown> = {}): PuzzleOut {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    brand: "Fixture Puzzles",
    title: "The Bookshop",
    piece_count: 1000,
    barcode: null,
    artist: null,
    dimensions: null,
    verified: false,
    source: "user",
    image_url: "https://cdn.example.com/bookshop.jpg",
    ...overrides,
  } as PuzzleOut;
}

describe("PuzzleImage lazy mirroring (v0.10.2)", () => {
  beforeEach(() => {
    mocked.mockReset();
  });

  it("swaps an external image URL to the mirrored local URL on view", async () => {
    mocked.mockResolvedValue(puzzle({ image_url: "/api/v1/media/catalog/abc123" }));

    render(<PuzzleImage puzzle={puzzle()} />);

    expect(mocked).toHaveBeenCalledWith("11111111-1111-1111-1111-111111111111");
    await waitFor(() =>
      expect(screen.getByRole("img")).toHaveAttribute(
        "src",
        "/api/v1/media/catalog/abc123",
      ),
    );
  });

  it("keeps rendering the external URL when mirroring fails", async () => {
    mocked.mockRejectedValue(new Error("cdn unreachable"));

    render(<PuzzleImage puzzle={puzzle()} />);

    await waitFor(() => expect(mocked).toHaveBeenCalled());
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "https://cdn.example.com/bookshop.jpg",
    );
  });

  it("does not retry a failed mirror within the page session", async () => {
    // A dead CDN link used to re-fire the mirror fetch on every mount —
    // every view of the puzzle logged another 422. One attempt per page
    // load; a reload (or a fixed fetch) retries.
    mocked.mockRejectedValue(new Error("cdn unreachable"));
    const dead = puzzle({ id: "22222222-2222-2222-2222-222222222222" });

    const first = render(<PuzzleImage puzzle={dead} />);
    await waitFor(() => expect(mocked).toHaveBeenCalledTimes(1));
    first.unmount();

    const second = render(<PuzzleImage puzzle={dead} />);
    await waitFor(() =>
      expect(second.getByRole("img")).toHaveAttribute(
        "src",
        "https://cdn.example.com/bookshop.jpg",
      ),
    );
    expect(mocked).toHaveBeenCalledTimes(1);
    second.unmount();
  });

  it("never mirrors local URLs, absent URLs, or form previews", () => {
    const local = render(
      <PuzzleImage puzzle={puzzle({ image_url: "/api/v1/media/catalog/x" })} />,
    );
    expect(local.container.querySelector("img")).toHaveAttribute(
      "src",
      "/api/v1/media/catalog/x",
    );
    local.unmount();

    const missing = render(<PuzzleImage puzzle={puzzle({ image_url: null })} />);
    expect(missing.getByText("No image")).toBeInTheDocument();
    missing.unmount();

    const preview = render(<PuzzleImage puzzle={puzzle()} lazyMirror={false} />);
    expect(preview.container.querySelector("img")).toHaveAttribute(
      "src",
      "https://cdn.example.com/bookshop.jpg",
    );

    expect(mocked).not.toHaveBeenCalled();
  });
});
