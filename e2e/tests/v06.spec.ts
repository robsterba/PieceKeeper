import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.6.0 acceptance: completions can be logged without a time, and speed
// competition sessions are tagged so the speed dashboard can show them on
// their own or aggregated with speed runs — casual solves never leak in.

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

  const email = `e2e-v06-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-three";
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

async function addItem(
  request: APIRequestContext,
  accessToken: string,
): Promise<{ id: string; title: string }> {
  const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
  const response = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      puzzle: {
        brand: `Tag Brand ${marker}`,
        title: `Tag Puzzle ${marker}`,
        piece_count: 500,
      },
      status: "unopened",
    },
  });
  expect(response.ok()).toBeTruthy();
  const item = (await response.json()) as { id: string; puzzle: { title: string } };
  return { id: item.id, title: item.puzzle.title };
}

async function logCompletion(
  request: APIRequestContext,
  accessToken: string,
  itemId: string,
  body: Record<string, unknown>,
): Promise<void> {
  const response = await request.post("/api/v1/completions", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { item_id: itemId, finished_at: "2026-12-01", ...body },
  });
  expect(response.ok()).toBeTruthy();
}

test.describe("v0.6.0: untimed completions and competition tagging", () => {
  test("a completion logs with no time entered", async ({ page, request }) => {
    const user = await inviteUser(request);
    const item = await addItem(request, user.accessToken);
    await loginViaUi(page, user);

    await page.goto(`/items/${item.id}`);
    await page.getByRole("link", { name: "Log completion" }).click();
    // No hours, no minutes: submit straight away.
    await page.getByRole("button", { name: "Log completion" }).click();
    // The reshelve prompt (v0.21) asks where the puzzle lives now; Skip
    // keeps the stored location and lands on the item page.
    await page.getByRole("button", { name: "Skip" }).click();

    const row = page.locator(".completion-row");
    await expect(row).toBeVisible();
    await expect(row).toContainText("untimed");
    await expect(row).toContainText("Casual");
    await expect(row).not.toContainText("pieces/min");

    // Untimed is still a completion: the item and the API agree.
    const completions = await request.get("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      params: { item_id: item.id },
    });
    const [completion] = (await completions.json()) as {
      active_seconds: number;
      mode: string;
    }[];
    expect(completion?.active_seconds).toBe(0);
    expect(completion?.mode).toBe("casual");
  });

  test("the speed dashboard splits competition stats from casual and speed runs", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const speedItem = await addItem(request, user.accessToken);
    const compItem = await addItem(request, user.accessToken);
    const casualItem = await addItem(request, user.accessToken);
    await logCompletion(request, user.accessToken, speedItem.id, {
      active_seconds: 300,
      mode: "speed",
    });
    await logCompletion(request, user.accessToken, compItem.id, {
      active_seconds: 600,
      mode: "competition",
      group_size: 2,
    });
    await logCompletion(request, user.accessToken, casualItem.id, {
      active_seconds: 3600,
    });
    await loginViaUi(page, user);

    await page.goto("/speed");

    // Aggregate is the default: both competitive solves, each tagged; the
    // casual solve never appears on the speed dashboard.
    await expect(page.locator(".speed-history-row", { hasText: speedItem.title })).toContainText(
      "Speed",
    );
    await expect(page.locator(".speed-history-row", { hasText: compItem.title })).toContainText(
      "Competition",
    );
    await expect(page.locator(".speed-history-row", { hasText: casualItem.title })).toHaveCount(0);

    // Competition stats on their own.
    await page.getByRole("button", { name: "Competitions" }).click();
    await expect(page.locator(".speed-history-row", { hasText: compItem.title })).toBeVisible();
    await expect(page.locator(".speed-history-row", { hasText: speedItem.title })).toHaveCount(0);

    // And plain speed runs on their own.
    await page.getByRole("button", { name: "Speed runs" }).click();
    await expect(page.locator(".speed-history-row", { hasText: speedItem.title })).toBeVisible();
    await expect(page.locator(".speed-history-row", { hasText: compItem.title })).toHaveCount(0);
  });

  test("the timer tags a competition session at stop time", async ({ page, request }) => {
    const user = await inviteUser(request);
    const item = await addItem(request, user.accessToken);
    await loginViaUi(page, user);

    await page.goto("/timer");
    await page.getByRole("button", { name: item.title }).click();
    await expect(page.getByTestId("timer-active")).toBeVisible();
    await page.getByRole("button", { name: "Finish" }).click();
    await page.getByLabel("Session type").selectOption("competition");
    await page.getByRole("button", { name: /Stop & log solve/ }).click();
    await expect(page.getByTestId("timer-done")).toBeVisible();

    const completions = await request.get("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      params: { item_id: item.id },
    });
    const [completion] = (await completions.json()) as { mode: string }[];
    expect(completion?.mode).toBe("competition");
  });
});
