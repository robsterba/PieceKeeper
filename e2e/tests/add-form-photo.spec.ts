import { expect, test } from "@playwright/test";
import { TINY_PNG, loginViaUi, registerUser } from "./helpers";

// v0.18 acceptance: when a scan finds nothing, the add screen itself can
// carry the box photo — pick a file up front, save, and the new catalog entry
// already has its image across the UI without a second trip through edit.

test.describe("v0.18: box photo in the add screen", () => {
  test("a photo picked while adding ships with the new catalog entry", async ({
    page,
    request,
  }) => {
    const user = await registerUser(request, "add-form-photo");
    await loginViaUi(page, user);

    // The scan-miss path lands on the add form with the barcode prefilled.
    const barcode = `40${Date.now()}`.slice(0, 13);
    await page.goto(`/items/new?barcode=${barcode}`);
    await expect(page.getByLabel("Barcode")).toHaveValue(barcode);

    const title = `Unscanned Vista ${Math.random().toString(36).slice(2, 7)}`;
    await page.getByLabel("Brand *").fill("Cobble Valley");
    await page.getByLabel("Title *").fill(title);
    await page.getByLabel("Pieces *").fill("500");

    // Pick the photo before saving; the preview shows it immediately.
    await page.getByTestId("box-photo-input").setInputFiles({
      name: "box.png",
      mimeType: "image/png",
      buffer: TINY_PNG,
    });
    await expect(page.getByTestId("box-photo-preview")).toBeVisible();
    await expect(page.getByRole("button", { name: "Replace photo" })).toBeVisible();

    await page.getByRole("button", { name: "Add to collection" }).click();

    // The item page shows the uploaded image right away, and it persists.
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.locator(".item-card-image img")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.locator(".item-card-image img")).toBeVisible();

    // The collection grid leads with the same image.
    await page.getByRole("link", { name: "PieceKeeper" }).click();
    const card = page.locator(".item-card").filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card.locator("img")).toBeVisible();
  });
});
