import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

// v0.16: personal puzzle ratings. The difficulty field is retired in favor of
// a 1-5 enjoyment rating that is private per member (the household analog of
// times): the shared catalog shows what was puzzled, not who liked it. Rated
// on the item page or at completion time; feeds the stats average.

interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

async function registerUser(request: APIRequestContext): Promise<UserCast> {
  const email = `e2e-v016-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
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
  workspaceId?: string,
): Promise<{ id: string; title: string }> {
  const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
  const title = `Rated Puzzle ${marker}`;
  const response = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      puzzle: { brand: "Rating Brand", title, piece_count: 1000 },
      status: "in_progress",
      ...(workspaceId ? { workspace_id: workspaceId } : {}),
    },
  });
  expect(response.ok()).toBeTruthy();
  return { id: ((await response.json()) as { id: string }).id, title };
}

async function setRatingViaApi(
  request: APIRequestContext,
  accessToken: string,
  itemId: string,
  rating: number,
): Promise<void> {
  const response = await request.put(`/api/v1/collection/items/${itemId}/rating`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { rating },
  });
  expect(response.ok()).toBeTruthy();
}

async function yourRatingViaApi(
  request: APIRequestContext,
  accessToken: string,
  itemId: string,
): Promise<number | null> {
  const response = await request.get(`/api/v1/collection/items/${itemId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { your_rating: number | null }).your_rating;
}

async function loginViaUi(page: Page, user: { email: string; password: string }): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

function starButton(page: Page, n: number) {
  return page.getByRole("button", { name: `${n} of 5`, exact: true });
}

function filledStars(page: Page) {
  return page.locator(".star.star-filled");
}

test.describe("v0.16: personal puzzle ratings", () => {
  test("a star rating set on the item page persists, clears, and feeds the stats average", async ({
    page,
    request,
  }) => {
    const user = await registerUser(request);
    const item = await addItem(request, user.accessToken);

    await loginViaUi(page, user);
    await page.goto(`/items/${item.id}`);

    // Rate four stars; the picker fills optimistically.
    await starButton(page, 4).click();
    await expect(filledStars(page)).toHaveCount(4);

    // It survives a reload (stored per member, not local state).
    await page.reload();
    await expect(starButton(page, 5)).toBeVisible();
    await expect(filledStars(page)).toHaveCount(4);

    // Clear removes it.
    await page.getByRole("button", { name: "Clear" }).click();
    await expect(filledStars(page)).toHaveCount(0);

    // A five-star rating shows up on the stats page as the average.
    await starButton(page, 5).click();
    await expect(filledStars(page)).toHaveCount(5);
    await page.goto("/stats");
    await expect(
      page.locator(".stat-card", { hasText: "average rating" }).locator(".stat-value"),
    ).toHaveText("5.0★");
  });

  test("a logged completion can carry an enjoyment rating", async ({ page, request }) => {
    const user = await registerUser(request);
    const item = await addItem(request, user.accessToken);

    await loginViaUi(page, user);
    await page.goto(`/items/${item.id}`);
    await page.getByRole("link", { name: "Log completion" }).click();

    await page.getByLabel("How much did you enjoy it?").selectOption("5");
    await page.getByRole("button", { name: "Log completion" }).click();
    // The reshelve prompt (v0.21) asks where the puzzle lives now; Skip
    // keeps the stored location and lands on the item page.
    await page.getByRole("button", { name: "Skip" }).click();

    // Back on the item page: the rating landed on the puzzle.
    await expect(page).toHaveURL(new RegExp(`/items/${item.id}$`));
    await expect(filledStars(page)).toHaveCount(5);

    // And the API agrees with the UI.
    expect(await yourRatingViaApi(request, user.accessToken, item.id)).toBe(5);
  });

  test("household members rate the same puzzle privately", async ({ page, request }) => {
    const owner = await registerUser(request);
    const workspace = await request.post("/api/v1/workspaces", {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      data: { name: "Rating Household" },
    });
    expect(workspace.ok()).toBeTruthy();
    const workspaceId = ((await workspace.json()) as { id: string }).id;

    const item = await addItem(request, owner.accessToken, workspaceId);

    // A second member joins the household.
    const memberEmail = `e2e-v016-m-${Date.now()}@example.com`;
    const memberPassword = "puzzle-times-two";
    const invite = await request.post("/api/v1/invites", {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      data: { workspace_id: workspaceId, role: "member" },
    });
    expect(invite.ok()).toBeTruthy();
    const joined = await request.post("/api/v1/auth/register", {
      data: {
        email: memberEmail,
        password: memberPassword,
        invite_token: ((await invite.json()) as { token: string }).token,
      },
    });
    expect(joined.ok()).toBeTruthy();
    const memberLogin = await request.post("/api/v1/auth/login", {
      data: { email: memberEmail, password: memberPassword },
    });
    const memberToken = ((await memberLogin.json()) as { access_token: string }).access_token;

    // The owner rates the puzzle five stars through the API.
    await setRatingViaApi(request, owner.accessToken, item.id, 5);

    // The member sees the same puzzle but their own (empty) rating.
    await loginViaUi(page, { email: memberEmail, password: memberPassword });
    await page.goto(`/items/${item.id}`);
    await expect(page.locator(".star-picker")).toBeVisible();
    await expect(filledStars(page)).toHaveCount(0);

    // The member disagrees: two stars, their own private opinion.
    await starButton(page, 2).click();
    await expect(filledStars(page)).toHaveCount(2);

    // Neither rating bled into the other's view.
    expect(await yourRatingViaApi(request, owner.accessToken, item.id)).toBe(5);
    expect(await yourRatingViaApi(request, memberToken, item.id)).toBe(2);
  });
});
