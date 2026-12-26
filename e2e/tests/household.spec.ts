import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.8.0 acceptance: a couple shares one household collection. Both see the
// same puzzles and each other's completed state (dates only); times, stats,
// and photos stay private to each member unless they switch on sharing. The
// join flow covers both a brand-new account (register with the invite token)
// and an existing one (accept in place), and a together-solve marks the whole
// household completed.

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
  return ((await login.json()) as { access_token: string }).access_token;
}

/** Register a user through an admin invite (the self-hosted bootstrap path). */
async function inviteUser(request: APIRequestContext): Promise<UserCast> {
  const adminToken = await ensureAdminToken(request);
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
  return registerWithToken(
    request,
    ((await invite.json()) as { token: string }).token,
  );
}

async function registerWithToken(
  request: APIRequestContext,
  inviteToken: string,
  name?: string,
): Promise<UserCast> {
  const email = `e2e-household-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-three";
  const registered = await request.post("/api/v1/auth/register", {
    data: {
      email,
      password,
      invite_token: inviteToken,
      ...(name ? { display_name: name } : {}),
    },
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

/** Chips and member lists show the display name (email local-part without
 * one); the household story reads better as people. */
async function setDisplayName(
  request: APIRequestContext,
  accessToken: string,
  name: string,
): Promise<void> {
  const response = await request.patch("/api/v1/users/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { display_name: name },
  });
  expect(response.ok()).toBeTruthy();
}

async function createHousehold(
  request: APIRequestContext,
  accessToken: string,
  name: string,
): Promise<{ id: string; name: string }> {
  const response = await request.post("/api/v1/workspaces", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { name },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string; name: string };
}

async function createHouseholdInvite(
  request: APIRequestContext,
  accessToken: string,
  workspaceId: string,
): Promise<string> {
  const response = await request.post("/api/v1/invites", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { workspace_id: workspaceId, role: "member" },
  });
  expect(response.ok()).toBeTruthy();
  return ((await response.json()) as { token: string }).token;
}

async function addItemToWorkspace(
  request: APIRequestContext,
  accessToken: string,
  workspaceId: string,
): Promise<{ id: string; title: string }> {
  const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
  const title = `Family Puzzle ${marker}`;
  const response = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      puzzle: { brand: "Household Brand", title, piece_count: 1000 },
      status: "unopened",
      workspace_id: workspaceId,
    },
  });
  expect(response.ok()).toBeTruthy();
  const item = (await response.json()) as { id: string };
  return { id: item.id, title };
}

test.describe("v0.8.0: household catalog", () => {
  test("a couple shares one collection with private times and a completed-by indicator", async ({
    page,
    request,
  }) => {
    const rob = await inviteUser(request);
    await setDisplayName(request, rob.accessToken, "Rob");
    await loginViaUi(page, rob);

    // Rob creates the household and an invite link from Settings.
    await page.goto("/settings");
    await page.getByTestId("household-name").fill("The Puzzle House");
    await page.getByTestId("create-household").click();
    await expect(page.getByTestId("household-members")).toBeVisible();
    await page.getByRole("button", { name: /create invite link/i }).click();
    const inviteText = (await page.getByTestId("invite-link").textContent())!;
    // token_urlsafe tokens also contain underscores; the URL slug ends at the
    // first character outside its alphabet.
    const inviteToken = inviteText.match(/invite\/([A-Za-z0-9_-]+)/)![1];
    const robWorkspaces = await request.get("/api/v1/workspaces", {
      headers: { Authorization: `Bearer ${rob.accessToken}` },
    });
    // is_shared — the household Rob just created. Viewer-relative
    // is_personal also matches the admin's workspace Rob was invited into.
    const householdId = (
      (await robWorkspaces.json()) as { id: string; is_shared: boolean }[]
    ).find((w) => w.is_shared)!.id;

    // Rob adds a puzzle; the picker offers both shelves and the household is
    // the default landing spot.
    await page.goto("/items/new");
    const addTo = page.getByTestId("add-to");
    await expect(addTo.locator("option", { hasText: "The Puzzle House" })).toHaveCount(1);
    await page.getByLabel(/^brand \*/i).fill("Household Brand");
    const marker = `Family Puzzle ${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
    await page.getByLabel(/^title \*/i).fill(marker);
    await page.getByLabel(/^pieces \*/i).fill("1000");
    await page.getByRole("button", { name: /add to collection/i }).click();
    await expect(page.getByRole("heading", { name: marker })).toBeVisible();
    const itemId = page.url().match(/items\/([0-9a-f-]+)/)![1];
    const createdItem = await request.get(`/api/v1/collection/items/${itemId}`, {
      headers: { Authorization: `Bearer ${rob.accessToken}` },
    });
    expect(((await createdItem.json()) as { workspace_id: string }).workspace_id).toBe(
      householdId,
    );

    // Rob logs a 1h completion; alone, no completed-by indicator appears.
    await page.getByRole("link", { name: "Log completion" }).click();
    await page.getByLabel("Hours").fill("1");
    await page.getByRole("button", { name: "Log completion" }).click();
    // The reshelve prompt (v0.21) asks where the puzzle lives now; this
    // flow keeps the stored location, so Skip lands on the item page.
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.locator(".completion-row")).toHaveCount(1);
    await expect(page.getByTestId("completed-by")).toHaveCount(0);

    // Sam arrives through the invite link: register with the token prefilled.
    await page.getByRole("button", { name: "Log out" }).click();
    // Wait for the logged-out header before navigating: a fast goto can
    // otherwise race the session cleanup and resurrect it on the next load.
    await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
    await page.goto(`/invite/${inviteToken}`);
    await page.getByRole("link", { name: /create an account/i }).click();
    await expect(page.getByLabel("Invite token")).toHaveValue(inviteToken);
    await page.getByLabel("Name").fill("Sam");
    const samEmail = `e2e-sam-${Date.now()}@example.com`;
    await page.getByLabel("Email").fill(samEmail);
    await page.getByLabel("Password").fill("puzzle-times-three");
    await page.getByRole("button", { name: "Register" }).click();
    await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();

    // The shared puzzle is on her shelf too; Rob's time is not.
    await expect(page.getByText(marker)).toBeVisible();
    await page.getByText(marker).click();
    await expect(page.getByRole("heading", { name: marker })).toBeVisible();
    await expect(page.getByTestId("completed-by")).toContainText("Rob");
    await expect(page.locator(".completion-row")).toHaveCount(0);

    // Sam logs her own 30m solve: the indicator now names both members.
    await page.getByRole("link", { name: "Log completion" }).click();
    await page.getByLabel("Minutes").fill("30");
    await page.getByRole("button", { name: "Log completion" }).click();
    // The reshelve prompt (v0.21) asks where the puzzle lives now; this
    // flow keeps the stored location, so Skip lands on the item page.
    await page.getByRole("button", { name: "Skip" }).click();
    const indicator = page.getByTestId("completed-by");
    await expect(indicator).toContainText("You");
    await expect(indicator).toContainText("Rob");
    await expect(page.locator(".completion-row")).toHaveCount(1);

    // Sam's stats count only her solve; Rob's chip stays off until he shares.
    await page.goto("/stats");
    await expect(page.getByText("1", { exact: true }).first()).toBeVisible();
    await expect(page.getByTestId("member-picker")).toContainText("Rob");
    await expect(page.getByRole("button", { name: "Rob" })).toBeDisabled();

    // Sam switches her own sharing on — self-service, never forced on anyone.
    await page.goto("/settings");
    await page.getByTestId("share-stats-me").locator("input").check();
    await expect(page.getByText(/visible to this household/i)).toBeVisible();
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();

    // Rob's mirror view: his own row, Sam's unlocked row, and her stats.
    await loginViaUi(page, rob);
    await page.goto(`/items/${itemId}`);
    const rows = page.locator(".completion-row");
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId("completion-member")).toHaveText("Sam");
    await expect(rows.filter({ hasText: "30m" })).toHaveCount(1);
    await expect(page.getByTestId("completed-by")).toContainText("Sam");

    await page.goto("/stats");
    await page.getByRole("button", { name: "Sam" }).click();
    // The summary stat proves the switched view; the history table repeats
    // the value, so a bare getByText would trip strict mode.
    await expect(page.locator(".stat-value", { hasText: "0.5h" })).toBeVisible();
  });

  test("an existing user joins via the invite link and a together-solve marks the household completed", async ({
    page,
    request,
  }) => {
    const rob = await inviteUser(request);
    await setDisplayName(request, rob.accessToken, "Rob");
    const household = await createHousehold(request, rob.accessToken, "The Puzzle House");
    const inviteToken = await createHouseholdInvite(request, rob.accessToken, household.id);
    const item = await addItemToWorkspace(request, rob.accessToken, household.id);

    // Alex already has an account: the invite link lands them in the household.
    const alex = await inviteUser(request);
    await loginViaUi(page, alex);
    await page.goto(`/invite/${inviteToken}`);
    await page.getByRole("button", { name: /join household/i }).click();
    await expect(page.getByTestId("invite-joined")).toContainText("The Puzzle House");

    // Rob logs a done-together solve (group of 2).
    const completion = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${rob.accessToken}` },
      data: {
        item_id: item.id,
        finished_at: "2026-12-03",
        active_seconds: 5400,
        group_size: 2,
      },
    });
    expect(completion.ok()).toBeTruthy();

    // Alex never logged a completion, yet the together-solve marks both.
    await page.goto(`/items/${item.id}`);
    const indicator = page.getByTestId("completed-by");
    await expect(indicator).toContainText("You");
    await expect(indicator).toContainText("Rob");
    await expect(page.locator(".completion-row")).toHaveCount(0);
  });
});
