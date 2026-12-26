import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// v0.17 usability: a logged completion flips the item to completed (no extra
// trip to the status dropdown), and the add form datalists surface previously
// used shelf names and tags so the vocabulary stays clean instead of forking
// near-duplicate spellings.

interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

async function registerUser(request: APIRequestContext): Promise<UserCast> {
  const email = `e2e-v017-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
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
    accessToken: ((await login.json()) as { access_token: string }).access_token,
  };
}

async function addItem(
  request: APIRequestContext,
  accessToken: string,
  overrides: { storage_location?: string; tags?: string[] } = {},
): Promise<{ id: string }> {
  const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
  const response = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      puzzle: { brand: "Usability Brand", title: `Puzzle ${marker}`, piece_count: 1000 },
      status: "in_progress",
      ...(overrides.storage_location
        ? { storage_location: overrides.storage_location }
        : {}),
      ...(overrides.tags ? { tags: overrides.tags } : {}),
    },
  });
  expect(response.ok()).toBeTruthy();
  return { id: ((await response.json()) as { id: string }).id };
}

async function loginViaUi(page: Page, user: { email: string; password: string }): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

test.describe("v0.17: completion status and form suggestions", () => {
  test("logging a completion flips the puzzle to completed by itself", async ({
    page,
    request,
  }) => {
    const user = await registerUser(request);
    const item = await addItem(request, user.accessToken);

    await loginViaUi(page, user);
    await page.goto(`/items/${item.id}`);

    // The shelf still says in progress before the solve is logged.
    await expect(page.getByLabel("Status")).toHaveValue("in_progress");

    await page.getByRole("link", { name: "Log completion" }).click();
    await page.getByRole("button", { name: "Log completion" }).click();
    // The reshelve prompt (v0.21) asks where the puzzle lives now; Skip
    // keeps the stored location and lands on the item page.
    await page.getByRole("button", { name: "Skip" }).click();

    // Back on the item page: the status followed the completion, no separate
    // dropdown trip needed.
    await expect(page).toHaveURL(new RegExp(`/items/${item.id}$`));
    await expect(page.getByLabel("Status")).toHaveValue("completed");
  });

  test("the add form datalists surface previously used shelf names and tags", async ({
    page,
    request,
  }) => {
    const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
    const user = await registerUser(request);
    await addItem(request, user.accessToken, {
      storage_location: `Shelf ${marker}`,
      tags: [`tag-${marker}`],
    });

    await loginViaUi(page, user);
    await page.goto("/items/new");

    // The datalists carry the vocabulary the user has already used.
    await expect(page.locator(`#pk-locations option[value="Shelf ${marker}"]`)).toHaveCount(1);
    await expect(page.locator(`#pk-tags option[value="tag-${marker}"]`)).toHaveCount(1);

    // And the inputs are wired to them.
    await expect(page.getByLabel("Storage location")).toHaveAttribute("list", "pk-locations");
    await expect(page.getByLabel("Tags (comma-separated)")).toHaveAttribute("list", "pk-tags");
  });
});
