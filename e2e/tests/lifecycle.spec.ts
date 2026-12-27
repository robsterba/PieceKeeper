import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.22 acceptance: one-tap lifecycle moves. A returned loan lands where
// reality puts it (completed if it was ever finished, unopened otherwise)
// and asks where it goes back; a wishlist puzzle becomes owned from its own
// page or straight from Discover; trading a puzzle away clears its shelf.

const ADMIN_EMAIL = "e2e-admin@example.com";
const ADMIN_PASSWORD = "correct-horse-battery";

interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

async function ensureAdminToken(request: APIRequestContext): Promise<string> {
  await request.post("/api/v1/auth/register", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const login = await request.post("/api/v1/auth/login", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBeTruthy();
  return ((await login.json()) as { access_token: string })["access_token"];
}

async function invitedUser(
  request: APIRequestContext,
  inviteToken: string,
): Promise<UserCast> {
  const email = `e2e-lifecycle-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-two";
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password, invite_token: inviteToken },
  });
  expect(registered.ok()).toBeTruthy();
  const login = await request.post("/api/v1/auth/login", {
    data: { email, password },
  });
  expect(login.ok()).toBeTruthy();
  return {
    email,
    password,
    accessToken: ((await login.json()) as { access_token: string })["access_token"],
  };
}

async function makeUser(request: APIRequestContext): Promise<UserCast> {
  const adminToken = await ensureAdminToken(request);
  const workspaces = await request.get("/api/v1/workspaces", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const personal = (
    (await workspaces.json()) as { id: string; is_personal: boolean }[]
  ).find((w) => w.is_personal)!;
  const invite = await request.post("/api/v1/invites", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { workspace_id: personal.id, role: "member" },
  });
  expect(invite.ok()).toBeTruthy();
  return invitedUser(
    request,
    ((await invite.json()) as { token: string }).token,
  );
}

async function addItem(
  request: APIRequestContext,
  token: string,
  data: Record<string, unknown>,
): Promise<string> {
  const added = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${token}` },
    data,
  });
  expect(added.ok()).toBeTruthy();
  return ((await added.json()) as { id: string }).id;
}

async function itemJson(
  request: APIRequestContext,
  token: string,
  itemId: string,
): Promise<{
  status: string;
  storage_location: string | null;
  borrower: string | null;
  missing_pieces: number | null;
}> {
  const detail = await request.get(`/api/v1/collection/items/${itemId}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(detail.ok()).toBeTruthy();
  return (await detail.json()) as {
    status: string;
    storage_location: string | null;
    borrower: string | null;
    missing_pieces: number | null;
  };
}

async function loginViaUi(page: Page, user: UserCast): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

function marker(name: string): string {
  return `${name} ${Math.random().toString(36).slice(2, 7)}`;
}

test.describe("One-tap lifecycle moves (v0.22)", () => {
  test("a returned loan lands completed or unopened and asks where it goes", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const finishedTitle = marker("Finished Loan");
    const freshTitle = marker("Fresh Loan");

    // One puzzle that was solved before it left, one that never was, plus a
    // shelf elsewhere so the prompt has a real chip to offer.
    const finishedId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title: finishedTitle, piece_count: 500 },
      status: "unopened",
      storage_location: "Shelf A",
    });
    const freshId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title: freshTitle, piece_count: 500 },
      status: "unopened",
      storage_location: "Shelf B",
    });
    await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title: marker("Vocabulary"), piece_count: 500 },
      status: "unopened",
      storage_location: "Loft",
    });

    const completion = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        item_id: finishedId,
        finished_at: new Date().toISOString().slice(0, 10),
        active_seconds: 3600,
      },
    });
    expect(completion.ok()).toBeTruthy();

    for (const [itemId, borrower] of [
      [finishedId, "Sam"],
      [freshId, "Alex"],
    ] as const) {
      const lent = await request.patch(`/api/v1/collection/items/${itemId}`, {
        headers: { Authorization: `Bearer ${user.accessToken}` },
        data: { status: "lent_out", borrower },
      });
      expect(lent.ok()).toBeTruthy();
    }

    await loginViaUi(page, user);
    await expect(page.getByTestId("loans-summary")).toContainText(
      "Out on loan (2)",
    );

    // The solved one comes back completed, and the prompt reshelves it.
    await page.getByTestId(`return-${finishedId}`).click();
    const prompt = page.getByTestId("reshelve-prompt");
    await expect(prompt).toBeVisible();
    await page.getByRole("button", { name: "Loft" }).click();
    await page.getByRole("button", { name: /Save location/i }).click();
    await expect(prompt).toHaveCount(0);
    await expect(page.getByTestId("loans-summary")).toContainText(
      "Out on loan (1)",
    );

    // The never-finished one comes back unopened; Skip keeps its shelf.
    await page.getByTestId(`return-${freshId}`).click();
    await expect(page.getByTestId("reshelve-prompt")).toBeVisible();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByTestId("reshelve-prompt")).toHaveCount(0);
    await expect(page.getByTestId("loans-summary")).toHaveCount(0);

    const finished = await itemJson(request, user.accessToken, finishedId);
    expect(finished.status).toBe("completed");
    expect(finished.storage_location).toBe("Loft");
    expect(finished.borrower).toBeNull();
    const fresh = await itemJson(request, user.accessToken, freshId);
    expect(fresh.status).toBe("unopened");
    expect(fresh.storage_location).toBe("Shelf B");
    expect(fresh.borrower).toBeNull();
  });

  test("I bought this moves a wishlist puzzle onto the shelf", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Wishful");
    const itemId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title, piece_count: 1000 },
      status: "wishlist",
    });

    await loginViaUi(page, user);
    await page.goto(`/items/${itemId}`);
    await expect(page.locator(".badge-wishlist")).toHaveText("Wishlist");
    await page.getByRole("button", { name: "I bought this" }).click();

    // The new puzzle gets a shelf in the same breath.
    const prompt = page.getByTestId("reshelve-prompt");
    await expect(prompt).toBeVisible();
    await page.getByTestId("reshelve-input").fill("Closet");
    await prompt.getByRole("button", { name: /Save location/i }).click();
    await expect(prompt).toHaveCount(0);

    await expect(page.locator(".badge-unopened")).toHaveText("Unopened");
    await expect(page.getByLabel("Stored at")).toHaveValue("Closet");
  });

  test("Discover flips a wishlist card to owned without leaving the page", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Discovery");
    const itemId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title, piece_count: 1000 },
      status: "wishlist",
    });

    await loginViaUi(page, user);
    await page.getByRole("link", { name: "Discover" }).first().click();
    const card = page.locator(".recommendation-card", { hasText: title });
    await expect(card).toBeVisible();
    await expect(card.locator(".badge-wishlist")).toHaveText("Wishlist");

    await card.getByRole("button", { name: "I bought this" }).click();

    // The list re-ranks with the puzzle owned: badge flipped, button gone.
    await expect(card.locator(".badge-unopened")).toHaveText("Unopened");
    await expect(
      card.getByRole("button", { name: "I bought this" }),
    ).toHaveCount(0);

    const item = await itemJson(request, user.accessToken, itemId);
    expect(item.status).toBe("unopened");
  });

  test("trading a puzzle away clears its shelf", async ({ page, request }) => {
    const user = await makeUser(request);
    const title = marker("Traded");
    const itemId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title, piece_count: 2000 },
      status: "completed",
      storage_location: "Shelf A",
    });

    await loginViaUi(page, user);
    await page.goto(`/items/${itemId}`);
    await expect(page.getByLabel("Stored at")).toHaveValue("Shelf A");

    await page.getByLabel("Status").selectOption("traded_away");

    // The shelf is gone the moment it leaves the collection.
    await expect(page.locator(".badge-traded_away")).toBeVisible();
    await expect(page.getByLabel("Stored at")).toHaveValue("");
    const item = await itemJson(request, user.accessToken, itemId);
    expect(item.status).toBe("traded_away");
    expect(item.storage_location).toBeNull();
  });

  test("the completion record survives trading away (v0.24)", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Record");
    const itemId = await addItem(request, user.accessToken, {
      puzzle: {
        brand: "Lifecycle",
        title,
        piece_count: 1500,
        // Covers tiles find items by the image's accessible name.
        image_url:
          "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='100%25' height='100%25' fill='%232F587F'/%3E%3C/svg%3E",
      },
      status: "unopened",
    });
    const completion = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: { item_id: itemId, finished_at: "2026-11-03", active_seconds: 5400 },
    });
    expect(completion.ok()).toBeTruthy();

    await loginViaUi(page, user);
    await page.goto(`/items/${itemId}`);
    await page.getByLabel("Status").selectOption("traded_away");

    // The record stays visible beside the possession status.
    await expect(page.locator(".badge-traded_away")).toBeVisible();
    await expect(page.getByTestId("completed-record-chip")).toHaveText(
      /Completed Nov 2026/,
    );

    // The default collection reads as the shelf: the gone puzzle is hidden.
    await page.goto("/");
    await expect(page.getByText(title)).toHaveCount(0);

    // The covers view first (the open sheet's backdrop blocks clicks), then
    // the filters sheet brings the history back — the assertions read the
    // tiles behind the transparent backdrop fine.
    await page.getByRole("button", { name: "Covers" }).click();
    await page.getByRole("button", { name: /filters/i }).click();
    await page.getByLabel("Show traded away").check();
    const tile = page
      .locator(".mini-card")
      .filter({ has: page.getByRole("img", { name: title }) });
    await expect(tile).toBeVisible();
    await expect(tile.locator(".mini-card-gone-badge")).toBeVisible();
    await expect(
      tile.locator('.mini-card-badge[aria-label="Completed by You"]'),
    ).toBeVisible();
  });

  test("the reshelve prompt records pieces on the way back to the shelf", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Piecekeeper");
    const itemId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title, piece_count: 1000 },
      status: "in_progress",
      storage_location: "Shelf A",
    });
    await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title: marker("Vocabulary"), piece_count: 500 },
      status: "unopened",
      storage_location: "Loft",
    });

    await loginViaUi(page, user);

    // First solve: two pieces did not make it back.
    await page.goto(`/items/${itemId}/log`);
    await page.getByRole("button", { name: "Log completion" }).click();
    const prompt = page.getByTestId("reshelve-prompt");
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "Missing some" }).click();
    await page.getByTestId("reshelve-missing").fill("2");
    await prompt.getByRole("button", { name: /Save location/i }).click();
    await expect(prompt).toHaveCount(0);

    await expect(page.getByText("Missing pieces")).toBeVisible();
    await expect(page.locator(".detail-grid")).toContainText("2");
    let item = await itemJson(request, user.accessToken, itemId);
    expect(item.missing_pieces ?? 0).toBe(2);

    // Second solve: the count is a truth-at-the-moment record, so "all
    // there" clears it again.
    await page.goto(`/items/${itemId}/log`);
    await page.getByRole("button", { name: "Log completion" }).click();
    await expect(prompt).toBeVisible();
    await prompt.getByRole("button", { name: "All there" }).click();
    await prompt.getByRole("button", { name: /Save location/i }).click();
    await expect(prompt).toHaveCount(0);
    item = await itemJson(request, user.accessToken, itemId);
    expect(item.missing_pieces ?? 0).toBe(0);
  });

  test("the add form guards against a second copy of the same puzzle", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Duplicate");
    const existingId = await addItem(request, user.accessToken, {
      puzzle: { brand: "Lifecycle", title, piece_count: 1000 },
      status: "wishlist",
    });

    await loginViaUi(page, user);
    await page.goto("/items/new");
    await page.getByLabel("Brand *").fill("lifecycle"); // case-insensitive match
    await page.getByLabel("Title *").fill(title);
    await page.getByLabel("Pieces *").fill("1000");
    await page.getByRole("button", { name: /add to collection/i }).click();

    // The guard names the shelf copy; Open beats retype.
    const notice = page.getByTestId("duplicate-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(title);
    await notice.getByRole("link", { name: "Open" }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/items/${existingId}`));

    // A deliberate second copy still saves — competitions want twins.
    await page.goto("/items/new");
    await page.getByLabel("Brand *").fill("Lifecycle");
    await page.getByLabel("Title *").fill(title);
    await page.getByLabel("Pieces *").fill("1000");
    await page.getByRole("button", { name: /add to collection/i }).click();
    await expect(page.getByTestId("duplicate-notice")).toBeVisible();
    await page.getByRole("button", { name: /add anyway/i }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();

    const listed = await request.get("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      params: { q: title },
    });
    expect(((await listed.json()) as { total: number }).total).toBe(2);
  });
});
