import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// Member check colors acceptance: each household member picks a check color in Settings,
// and the covers grid shows one colored check per member who finished a
// puzzle — Rob's blue and Heather's purple answer "who has done this one?"
// at a glance. Members without a chosen color keep the default green, and a
// manually completed status (no logged completions) keeps the neutral check.

const ADMIN_EMAIL = "e2e-admin@example.com";
const ADMIN_PASSWORD = "correct-horse-battery";

// Covers tiles carry no text, so each tile is found by its image's
// accessible name ("brand title") — the items need a real image_url.
const BOX_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='100%25' height='100%25' fill='%232F587F'/%3E%3Ccircle cx='200' cy='150' r='60' fill='%23F5F8FA'/%3E%3C/svg%3E";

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

async function invitedUser(
  request: APIRequestContext,
  inviteToken: string,
  name: string,
): Promise<UserCast> {
  const email = `e2e-colors-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-two";
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password, invite_token: inviteToken, display_name: name },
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

async function loginViaUi(page: Page, user: UserCast): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

/** Pick a check color from the Settings profile card and save it. */
async function pickCheckColor(page: Page, color: string): Promise<void> {
  await page.goto("/settings");
  await page.getByTestId(`color-${color}`).click();
  await expect(page.getByTestId(`color-${color}`)).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("button", { name: "Save profile" }).click();
  await expect(page.getByText("Profile saved.")).toBeVisible();
}

test.describe("Member check colors", () => {
  test("colored checks on the covers grid show who finished what", async ({
    page,
    request,
  }) => {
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
    const rob = await invitedUser(
      request,
      ((await invite.json()) as { token: string }).token,
      "Rob",
    );

    // Rob creates the household; Heather joins through an invite token.
    const household = await request.post("/api/v1/workspaces", {
      headers: { Authorization: `Bearer ${rob.accessToken}` },
      data: { name: "The Puzzle House" },
    });
    expect(household.ok()).toBeTruthy();
    const householdId = ((await household.json()) as { id: string }).id;
    const heatherInvite = await request.post("/api/v1/invites", {
      headers: { Authorization: `Bearer ${rob.accessToken}` },
      data: { workspace_id: householdId, role: "member" },
    });
    expect(heatherInvite.ok()).toBeTruthy();
    const heather = await invitedUser(
      request,
      ((await heatherInvite.json()) as { token: string }).token,
      "Heather",
    );

    // Each member picks a color: Rob through the Settings UI (the choice
    // survives a reload), Heather through the API — the same PATCH the
    // picker sends.
    await loginViaUi(page, rob);
    await pickCheckColor(page, "blue");
    await page.reload();
    await expect(page.getByTestId("color-blue")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const heatherColor = await request.patch("/api/v1/users/me", {
      headers: { Authorization: `Bearer ${heather.accessToken}` },
      data: { color: "purple" },
    });
    expect(heatherColor.ok()).toBeTruthy();

    // Rob adds one puzzle; both members log their own completion.
    const marker = `Summit ${Math.random().toString(36).slice(2, 7)}`;
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${rob.accessToken}` },
      data: {
        puzzle: {
          brand: "Household Brand",
          title: marker,
          piece_count: 1000,
          image_url: BOX_IMAGE,
        },
        status: "unopened",
        workspace_id: householdId,
      },
    });
    expect(added.ok()).toBeTruthy();
    const itemId = ((await added.json()) as { id: string }).id;
    for (const [user, iso] of [
      [rob, "2026-12-01"],
      [heather, "2026-12-02"],
    ] as const) {
      const completion = await request.post("/api/v1/completions", {
        headers: { Authorization: `Bearer ${user.accessToken}` },
        data: { item_id: itemId, finished_at: iso, active_seconds: 3600 },
      });
      expect(completion.ok()).toBeTruthy();
    }

    // The covers grid: one check per member, each in their color. Rob's own
    // badge reads "You", Heather's carries her name. Covers tiles carry no
    // title text, so the tile is found by its image's accessible name.
    await page.goto("/");
    await page.getByRole("button", { name: "Covers" }).click();
    const solvedTile = page
      .locator(".mini-card")
      .filter({ has: page.getByRole("img", { name: marker }) });
    const robCheck = solvedTile.locator(
      '.mini-card-badge[aria-label="Completed by You"]',
    );
    const heatherCheck = solvedTile.locator(
      '.mini-card-badge[aria-label="Completed by Heather"]',
    );
    await expect(robCheck).toHaveCSS("background-color", "rgb(62, 123, 214)");
    await expect(heatherCheck).toHaveCSS("background-color", "rgb(124, 92, 214)");

    // The grid card's completed-by line leads each name with the same dot.
    await page.getByRole("button", { name: "Grid" }).click();
    const card = page.locator(".item-card").filter({ hasText: marker });
    const completedBy = card.getByTestId("completed-by");
    await expect(completedBy).toContainText("Heather");
    await expect(completedBy.locator(".member-dot")).toHaveCount(2);
    const dotFor = (name: string) =>
      completedBy
        .locator(".completed-by-member")
        .filter({ hasText: name })
        .locator(".member-dot");
    await expect(dotFor("You")).toHaveCSS("background-color", "rgb(62, 123, 214)");
    await expect(dotFor("Heather")).toHaveCSS("background-color", "rgb(124, 92, 214)");

    // The household card in Settings shows the same dots next to names.
    await page.goto("/settings");
    const members = page.getByTestId("household-members");
    await expect(members).toContainText("Heather");
    const memberDotFor = (name: string) =>
      members
        .locator(".member-row")
        .filter({ hasText: name })
        .locator(".member-dot");
    await expect(memberDotFor("Rob")).toHaveCSS("background-color", "rgb(62, 123, 214)");
    await expect(memberDotFor("Heather")).toHaveCSS("background-color", "rgb(124, 92, 214)");
  });

  test("unset colors and manual statuses keep the default green check", async ({
    page,
    request,
  }) => {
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
      "Solo",
    );

    // A manually completed status (no logged completion): the neutral check.
    const marker = `Manual ${Math.random().toString(36).slice(2, 7)}`;
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        puzzle: {
          brand: "Household Brand",
          title: marker,
          piece_count: 500,
          image_url: BOX_IMAGE,
        },
        status: "completed",
      },
    });
    expect(added.ok()).toBeTruthy();

    // A logged completion with no chosen color: the default green.
    const solvedMarker = `Logged ${Math.random().toString(36).slice(2, 7)}`;
    const solved = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        puzzle: {
          brand: "Household Brand",
          title: solvedMarker,
          piece_count: 500,
          image_url: BOX_IMAGE,
        },
        status: "unopened",
      },
    });
    expect(solved.ok()).toBeTruthy();
    const completion = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        item_id: ((await solved.json()) as { id: string }).id,
        finished_at: "2026-12-03",
        active_seconds: 1800,
      },
    });
    expect(completion.ok()).toBeTruthy();

    await loginViaUi(page, user);
    await page.getByRole("button", { name: "Covers" }).click();
    const manualTile = page
      .locator(".mini-card")
      .filter({ has: page.getByRole("img", { name: marker }) });
    await expect(
      manualTile.locator('.mini-card-badge[aria-label="Completed"]'),
    ).toHaveCSS("background-color", "rgb(47, 168, 96)");
    const loggedTile = page
      .locator(".mini-card")
      .filter({ has: page.getByRole("img", { name: solvedMarker }) });
    await expect(
      loggedTile.locator('.mini-card-badge[aria-label="Completed by You"]'),
    ).toHaveCSS("background-color", "rgb(47, 168, 96)");
  });
});
