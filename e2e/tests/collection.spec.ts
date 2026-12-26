import { expect, type APIRequestContext, type Page, test } from "@playwright/test";

// Phase 1 acceptance: add a puzzle in under 30 seconds manually, log a past
// completion, stats reflect it — on desktop and 375px mobile (plan §12).
//
// State is arranged via the API (fresh invited user per test); the UI drives
// exactly what is under test: the add form, the completion form, the stats.

const ADMIN_EMAIL = "e2e-admin@example.com";
const ADMIN_PASSWORD = "correct-horse-battery";

interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

async function ensureAdmin(request: APIRequestContext): Promise<string> {
  await request.post("/api/v1/auth/register", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const login = await request.post("/api/v1/auth/login", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBeTruthy();
  return ((await login.json()) as { access_token: string }).access_token;
}

async function inviteUser(request: APIRequestContext): Promise<UserCast> {
  const adminToken = await ensureAdmin(request);
  const workspaces = await request.get("/api/v1/workspaces", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const personal = (
    (await workspaces.json()) as { id: string; is_personal: boolean }[]
  ).find((w) => w.is_personal);
  const invite = await request.post("/api/v1/invites", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { workspace_id: personal!.id, role: "member" },
  });
  expect(invite.ok()).toBeTruthy();
  const token = ((await invite.json()) as { token: string }).token;

  const email = `e2e-collector-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-two";
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password, invite_token: token },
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

async function loginViaUi(page: Page, user: UserCast): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

test("add a puzzle manually, log a completion, see it in stats", async ({
  page,
  request,
}) => {
  const user = await inviteUser(request);
  await loginViaUi(page, user);

  // Add puzzle: brand, title, pieces — the under-30-seconds flow.
  await page.getByRole("link", { name: "Add puzzle" }).first().click();
  await expect(page.getByRole("heading", { name: "Add puzzle" })).toBeVisible();
  const marker = `Harbor ${Math.random().toString(36).slice(2, 7)}`;
  await page.getByLabel("Brand *").fill("Ravensburger");
  await page.getByLabel("Title *").fill(marker);
  await page.getByLabel("Pieces *").fill("1000");
  await page.getByLabel("Tags (comma-separated)").fill("harbor, ships");
  await page.getByRole("button", { name: "Add to collection" }).click();

  // Detail page shows the new item.
  await expect(page.getByRole("heading", { name: marker })).toBeVisible();
  await expect(page.getByText("Ravensburger")).toBeVisible();
  await expect(page.getByText("1,000")).toBeVisible();
  await expect(page.locator(".badge-unopened")).toBeVisible();

  // Log a past completion: 1h 40m = 6000s.
  await page.getByRole("link", { name: "Log completion" }).click();
  await page.getByLabel("Hours").fill("1");
  await page.getByLabel("Minutes").fill("40");
  await page.getByRole("button", { name: "Log completion" }).click();
  // The reshelve prompt (v0.21) asks where the puzzle lives now; this flow
  // keeps the stored location, so Skip lands on the item page as before.
  await page.getByRole("button", { name: "Skip" }).click();

  // Back on the detail page: the completion is listed with its rate.
  await expect(page.getByText("1h 40m")).toBeVisible();
  await expect(page.getByText("10 pieces/min")).toBeVisible();

  // Status change through the UI.
  await page.getByLabel("Status").selectOption("completed");
  await expect(page.locator(".badge-completed")).toBeVisible();

  // Stats reflect the completion (navigated from the collection page).
  await page.getByRole("link", { name: "Collection" }).first().click();
  await page.getByRole("link", { name: "Stats" }).first().click();
  await expect(page.getByText("puzzles completed")).toBeVisible();
  await expect(page.locator(".stat-value").first()).toHaveText("1");
  await expect(page.getByText("1,000")).toBeVisible(); // pieces assembled
  await expect(page.getByRole("row").filter({ hasText: "1000-1499" })).toContainText(
    "10.0",
  );

  // Collection list shows the card with the solved count.
  await page.getByRole("link", { name: "Collection" }).first().click();
  await expect(page.getByRole("link", { name: new RegExp(marker) })).toBeVisible();
  await expect(page.getByText("Solved 1 time")).toBeVisible();

  // Search narrows the list.
  await page.getByLabel("Search collection").fill(marker);
  await expect(page.locator(".item-card")).toHaveCount(1);
});

test("CSV export downloads the collection", async ({ page, request }) => {
  const user = await inviteUser(request);
  const created = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${user.accessToken}` },
    data: {
      puzzle: { brand: "Cobble Hill", title: "Map of the World", piece_count: 2000 },
      tags: ["maps"],
    },
  });
  expect(created.ok()).toBeTruthy();

  await loginViaUi(page, user);

  // v0.9.0: the CSV tools live on Settings, off the collection screen.
  await page.goto("/settings");
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export CSV" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/piecekeeper-collection-\d{8}\.csv/);
});

test("empty collection shows the onboarding nudge", async ({ page, request }) => {
  const user = await inviteUser(request);
  await loginViaUi(page, user);
  await expect(
    page.getByText(/Your collection is empty. Add your first puzzle/i),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Add puzzle" }).first(),
  ).toBeVisible();
});

test("lent-out flow asks for the lender and shows it on the card", async ({
  page,
  request,
}) => {
  const user = await inviteUser(request);
  await loginViaUi(page, user);

  const marker = `Garden ${Math.random().toString(36).slice(2, 7)}`;
  await page.getByRole("link", { name: "Add puzzle" }).first().click();
  await page.getByLabel("Brand *").fill("Eurographics");
  await page.getByLabel("Title *").fill(marker);
  await page.getByLabel("Pieces *").fill("500");
  await page.getByLabel("Status").selectOption("lent_out");
  await page.getByLabel("Lent to *").fill("Sam");
  await page.getByRole("button", { name: "Add to collection" }).click();

  await expect(page.getByRole("heading", { name: marker })).toBeVisible();
  await expect(page.locator(".badge-lent_out")).toBeVisible();
  await expect(page.getByText(/Lent out since/)).toBeVisible();
});

test("storage location sits next to status and persists after reload", async ({
  page,
  request,
}) => {
  const user = await inviteUser(request);
  const marker = `Attic ${Math.random().toString(36).slice(2, 7)}`;
  const created = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${user.accessToken}` },
    data: {
      puzzle: { brand: "Ravensburger", title: marker, piece_count: 1500 },
      status: "completed",
    },
  });
  expect(created.ok()).toBeTruthy();
  const itemId = ((await created.json()) as { id: string }).id;

  await loginViaUi(page, user);
  await page.goto(`/items/${itemId}`);

  // The storage field shares the row with the status control.
  await expect(page.getByLabel("Status")).toBeVisible();
  const storage = page.getByLabel("Stored at");
  await expect(storage).toHaveValue("");

  // Saving updates in place.
  await storage.fill("Shelf 3");
  await page.getByRole("button", { name: "Save location" }).click();
  await expect(page.getByLabel("Stored at")).toHaveValue("Shelf 3");

  // The location survives a reload — it was persisted server-side.
  await page.reload();
  await expect(page.getByLabel("Stored at")).toHaveValue("Shelf 3");
});
