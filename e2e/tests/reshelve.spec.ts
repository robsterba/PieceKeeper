import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.21 acceptance: the shelf keeps up with the solve. A logged completion
// asks "where does it live now?" — one chip tap reshelves the puzzle — and
// a started timer puts it in progress on its own. The prompt can be turned
// off per device, from its own checkbox or from Settings.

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
  const email = `e2e-reshelve-${Date.now()}-${Math.random()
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

async function addUserWithPuzzles(
  request: APIRequestContext,
): Promise<{ user: UserCast; itemIds: string[]; titles: string[] }> {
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
  const user = await invitedUser(
    request,
    ((await invite.json()) as { token: string }).token,
  );

  // Two shelved puzzles so the location vocabulary has real names to offer.
  const itemIds: string[] = [];
  const titles: string[] = [];
  for (const [name, location] of [
    ["Fresh Snow", "Shelf A"],
    ["Quiet Harbor", "Loft"],
  ] as const) {
    const title = `${name} ${Math.random().toString(36).slice(2, 7)}`;
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        puzzle: { brand: "Reshelve Brand", title, piece_count: 500 },
        status: "unopened",
        storage_location: location,
      },
    });
    expect(added.ok()).toBeTruthy();
    itemIds.push(((await added.json()) as { id: string }).id);
    titles.push(title);
  }
  return { user, itemIds, titles };
}

async function loginViaUi(page: Page, user: UserCast): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

test.describe("Reshelve prompt and timer-driven status (v0.21)", () => {
  test("a logged completion asks where the puzzle lives and one tap reshelves", async ({
    page,
    request,
  }) => {
    const { user, itemIds, titles } = await addUserWithPuzzles(request);
    await loginViaUi(page, user);

    // Log a completion on the first puzzle from its page.
    await page.goto(`/items/${itemIds[0]}`);
    await page.getByRole("link", { name: "Log completion" }).click();
    await page.getByRole("button", { name: "Log completion" }).click();

    // The form is replaced by the reshelve question, prefilled with the
    // shelf the puzzle came from, offering the household's other shelves.
    const prompt = page.getByTestId("reshelve-prompt");
    await expect(prompt).toBeVisible();
    await expect(page.getByTestId("reshelve-input")).toHaveValue("Shelf A");
    await expect(page.getByRole("button", { name: "Loft" })).toBeVisible();

    // One chip tap, one save: the item page shows the new shelf.
    await page.getByRole("button", { name: "Loft" }).click();
    await page.getByRole("button", { name: /Save location/i }).click();
    await expect(page.getByRole("heading", { name: titles[0] })).toBeVisible();
    await expect(page.getByLabel("Stored at")).toHaveValue("Loft");

    // The solve also flipped the status, as since v0.17.
    await expect(page.locator(".badge-completed")).toHaveText("Completed");
  });

  test("starting a timer puts the puzzle in progress on its own", async ({
    page,
    request,
  }) => {
    const { user, itemIds, titles } = await addUserWithPuzzles(request);
    await loginViaUi(page, user);

    // Unopened on the shelf...
    await page.goto(`/items/${itemIds[1]}`);
    await expect(page.locator(".badge-unopened")).toHaveText("Unopened");

    // ...in progress the moment the timer starts.
    await page.getByRole("link", { name: "Time this solve" }).click();
    await page.getByRole("button", { name: titles[1] }).click();
    await expect(page.getByTestId("timer-active")).toBeVisible();
    await page.goto(`/items/${itemIds[1]}`);
    await expect(page.locator(".badge-in_progress")).toHaveText("In progress");

    // Stop the solve: the done card asks where it goes, and Skip keeps the
    // stored location untouched.
    await page.goto("/timer");
    await page.getByRole("button", { name: "Finish" }).click();
    await page.getByRole("button", { name: /Stop & log solve/i }).click();
    await expect(page.getByText("Solve logged")).toBeVisible();
    await expect(page.getByTestId("reshelve-prompt")).toBeVisible();
    await page.getByRole("button", { name: "Skip" }).click();
    await expect(page.getByTestId("reshelve-prompt")).toHaveCount(0);

    const detail = await request.get(`/api/v1/collection/items/${itemIds[1]}`, {
      headers: { Authorization: `Bearer ${user.accessToken}` },
    });
    expect(((await detail.json()) as { storage_location: string | null }).storage_location).toBe(
      "Loft",
    );
  });

  test("the prompt stays retired after asking it not to show again", async ({
    page,
    request,
  }) => {
    const { user, itemIds, titles } = await addUserWithPuzzles(request);
    await loginViaUi(page, user);

    // First completion: retire the prompt from its own checkbox.
    await page.goto(`/items/${itemIds[0]}/log`);
    await page.getByRole("button", { name: "Log completion" }).click();
    await expect(page.getByTestId("reshelve-prompt")).toBeVisible();
    await page
      .getByRole("checkbox", { name: /don't ask after completions/i })
      .click();
    await expect(page.getByRole("heading", { name: titles[0] })).toBeVisible();

    // Second completion: straight to the item page, no question asked. The
    // Settings switch reflects the retired state and can bring it back.
    await page.goto(`/items/${itemIds[1]}/log`);
    await page.getByRole("button", { name: "Log completion" }).click();
    await expect(page.getByRole("heading", { name: titles[1] })).toBeVisible();
    await expect(page.getByTestId("reshelve-prompt")).toHaveCount(0);

    await page.goto("/settings");
    const toggle = page.getByTestId("reshelve-toggle");
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
  });
});
