import { expect, test, type APIRequestContext } from "@playwright/test";
import { inviteUser, loginViaUi, marker } from "./helpers";

// v0.5.0 acceptance: the item page leads with the box image, loans are
// visible (card chip + loans summary), and the table view gives dense
// sortable rows that persist like the other views.

async function addItem(
  request: APIRequestContext,
  token: string,
  data: Record<string, unknown>,
): Promise<{ id: string; puzzleId: string }> {
  const added = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  expect(added.ok()).toBeTruthy();
  const body = (await added.json()) as { id: string; puzzle: { id: string } };
  return { id: body.id, puzzleId: body.puzzle.id };
}

test.describe("v0.5.0 collection in depth", () => {
  test("box image, loans, and the table view", async ({ page, request }) => {
    const user = await inviteUser(request, "loans-table-view");
    const withImage = marker("Summit");
    const lentTitle = marker("Loaner");
    const small = marker("Tiny");
    const big = marker("Grand");

    // A lent-out puzzle, out for ~5 weeks.
    const lent = await addItem(request, user.accessToken, {
      puzzle: { brand: "Educa", title: lentTitle, piece_count: 500 },
      status: "lent_out",
      borrower: "Sam",
      lent_out_at: new Date(Date.now() - 35 * 86_400_000)
        .toISOString()
        .slice(0, 10),
      missing_pieces: 0,
      tags: [],
    });

    const pictured = await addItem(request, user.accessToken, {
      puzzle: { brand: "Ravensburger", title: withImage, piece_count: 1000 },
      status: "unopened",
      missing_pieces: 0,
      tags: [],
    });
    const uploaded = await request.post(
      `/api/v1/catalog/puzzles/${pictured.puzzleId}/image`,
      {
        headers: { Authorization: `Bearer ${user.accessToken}` },
        multipart: {
          file: {
            name: "box.png",
            mimeType: "image/png",
            buffer: Buffer.from(
              // 1x1 red PNG: decodes server-side (same payload as TINY_PNG).
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
              "base64",
            ),
          },
        },
      },
    );
    expect(uploaded.ok()).toBeTruthy();

    await addItem(request, user.accessToken, {
      puzzle: { brand: "Cobble Hill", title: small, piece_count: 300 },
      status: "unopened",
      missing_pieces: 0,
      tags: [],
    });
    await addItem(request, user.accessToken, {
      puzzle: { brand: "Cobble Hill", title: big, piece_count: 2000 },
      status: "unopened",
      missing_pieces: 0,
      tags: [],
    });

    await loginViaUi(page, user);

    // Loans: the summary card and the card chip both surface the duration.
    await expect(page.getByText(/Out on loan \(1\)/)).toBeVisible();
    const loanRow = page.getByText(/lent to Sam — out for \d+ weeks/);
    await expect(loanRow).toBeVisible();

    // The item page leads with the box image.
    await page.goto(`/items/${pictured.id}`);
    const img = page.getByRole("img", { name: new RegExp(withImage) });
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute("src", /^\/api\/v1\/media\/catalog\//);

    // Table view: dense rows, sorted by clicking the Pieces header.
    await page.getByRole("link", { name: "PieceKeeper" }).click();
    await page.getByRole("button", { name: "Table" }).click();
    const table = page.locator(".collection-table");
    await expect(table).toBeVisible();

    await page
      .getByRole("button", { name: /^Pieces/ })
      .click(); // default pieces_desc after first click
    await expect(page.getByRole("columnheader", { name: "Pieces ▼" })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    const firstPieces = table.locator("tbody tr").first().locator("td").nth(2);
    await expect(firstPieces).toHaveText("2,000");
    await expect(table.getByRole("link", { name: lentTitle })).toBeVisible();

    // Ascending toggle flips the order.
    await page.getByRole("button", { name: "Pieces ▼" }).click();
    await expect(
      page.getByRole("columnheader", { name: "Pieces ▲" }),
    ).toHaveAttribute("aria-sort", "ascending");
    await expect(table.locator("tbody tr").first().locator("td").nth(2)).toHaveText(
      "300",
    );

    // The view persists across a reload.
    await page.reload();
    await expect(page.locator(".collection-table")).toBeVisible();
  });
});
