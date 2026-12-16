import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// v0.18 acceptance: when a scan finds nothing, the add screen itself can
// carry the box photo — pick a file up front, save, and the new catalog entry
// already has its image across the UI without a second trip through edit.

interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

async function registerUser(request: APIRequestContext): Promise<UserCast> {
  const email = `e2e-v018-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-two";
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password },
  });
  expect(registered.ok()).toBeTruthy();
  const login = await request.post("/api/v1/auth/login", {
    data: { email, password },
  });
  expect(login.ok()).toBeTruthy();
  return {
    email,
    password,
    accessToken: ((await login.json()) as { access_token: string })
      .access_token,
  };
}

async function loginViaUi(page: Page, user: UserCast): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

test.describe("v0.18: box photo in the add screen", () => {
  test("a photo picked while adding ships with the new catalog entry", async ({
    page,
    request,
  }) => {
    const user = await registerUser(request);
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
