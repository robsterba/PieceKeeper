import { expect, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TINY_PNG, inviteUser, loginViaUi, marker } from "./helpers";

// v0.4.0 acceptance: a box image uploaded from the item page shows up across
// the UI (persisted server-side, served from the public media route), and a
// CSV import lands rows in the collection with a row-level report.

test.describe("v0.4.0 box images", () => {
  test("an uploaded box image persists and shows across the UI", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "box-images-csv");
    const title = marker("Summit");
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        puzzle: { brand: "Ravensburger", title, piece_count: 1000 },
        status: "unopened",
        missing_pieces: 0,
        tags: [],
      },
    });
    expect(added.ok()).toBeTruthy();
    const { id: itemId } = (await added.json()) as { id: string };

    await loginViaUi(page, user);
    await page.goto(`/items/${itemId}`);
    await page.getByRole("button", { name: "Edit catalog details" }).click();

    // Upload replaces the URL with the persisted media URL and previews it.
    await page.locator('input[type="file"]').setInputFiles({
      name: "box.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    const urlField = page.getByLabel(/Image URL/);
    await expect(urlField).toHaveValue(/^\/api\/v1\/media\/catalog\//);
    await expect(page.locator(".image-edit-preview img")).toBeVisible();

    await page.getByRole("button", { name: "Save catalog entry" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();

    // The collection grid now leads with the image.
    await page.getByRole("link", { name: "PieceKeeper" }).click();
    const card = page.locator(".item-card").filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card.locator("img")).toBeVisible();
  });
});

test.describe("v0.4.0 CSV import", () => {
  test("imports good rows, reports bad ones, and refreshes the collection", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "box-images-csv");
    await loginViaUi(page, user);

    // v0.9.0: import lives on Settings; the panel is always expanded there.
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Import CSV" })).toBeVisible();

    // The template downloads for later edits.
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download template" }).click();
    expect((await downloadPromise).suggestedFilename()).toBe(
      "piecekeeper-import-template.csv",
    );

    const first = marker("Harbor");
    const second = marker("Lagoon");
    const csv = [
      "brand,title,piece_count,status,tags",
      `Ravensburger,${first},1000,completed,"sea; boats"`,
      `Educa,${second},500,wishlist,`,
      `Educa,Broken row,many,,`,
    ].join("\n");
    mkdirSync(join(tmpdir(), "piecekeeper-e2e"), { recursive: true });
    const csvPath = join(tmpdir(), "piecekeeper-e2e", `import-${Date.now()}.csv`);
    writeFileSync(csvPath, csv, "utf-8");

    await page.locator('input[type="file"]').setInputFiles(csvPath);

    await expect(page.getByText(/Imported 2 items, 1 row failed/)).toBeVisible();
    await expect(page.getByText(/Row 3: piece_count/)).toBeVisible();

    // The imported rows are on the collection when we head back.
    await page.goto("/");
    await expect(page.locator(".item-card").filter({ hasText: first })).toBeVisible();
    await expect(page.locator(".item-card").filter({ hasText: second })).toBeVisible();
  });
});
