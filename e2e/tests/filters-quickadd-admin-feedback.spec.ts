import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD, ensureAdmin, openAdminTab, type UserCast } from "./helpers";

// v0.9.2 acceptance: the quick-wins batch — piece-count bounds filter the
// collection; Quick Add replaces Scan in the nav (panels chosen in Settings:
// add by URL, scan/enter a UPC, or both); a header feedback box where anyone
// can send a bug/idea/question that superusers review in Settings.

const FIXTURE_URL = "http://api:8000/url-fixture-store.html";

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

  const email = `e2e-qw-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "quick-wins-password";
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

async function loginViaUi(page: Page, email: string, password: string): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

async function addItem(
  request: APIRequestContext,
  accessToken: string,
  title: string,
  pieces: number,
): Promise<void> {
  const created = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { puzzle: { brand: "Ravensburger", title, piece_count: pieces } },
  });
  expect(created.ok()).toBeTruthy();
}

test.describe("v0.9.2: quick wins", () => {
  test("piece-count bounds narrow the collection", async ({ page, request }) => {
    const user = await inviteUser(request);
    const marker = `Bounds ${Math.random().toString(36).slice(2, 7)}`;
    // Distinct words, not piece counts: card text formats numbers ("1,500")
    // and substring matches would collide.
    await addItem(request, user.accessToken, `${marker} Wee`, 500);
    await addItem(request, user.accessToken, `${marker} Mid`, 1000);
    await addItem(request, user.accessToken, `${marker} Big`, 1500);
    await loginViaUi(page, user.email, user.password);

    const piecesFilter = page.getByLabel("Pieces", { exact: true });
    // Lower bound: the 500-piece puzzle drops out.
    await page.getByRole("button", { name: /filters/i }).click();
    await piecesFilter.fill("1000+");
    await expect(page.locator(".item-card")).toHaveCount(2);
    await expect(page.locator(".item-card").filter({ hasText: "Wee" })).toHaveCount(0);

    // A range narrows to the single in-range puzzle.
    await piecesFilter.fill("1000-1200");
    await expect(page.locator(".item-card")).toHaveCount(1);
    await expect(page.locator(".item-card").filter({ hasText: "Mid" })).toHaveCount(1);

    // A bare number is an exact-size match.
    await piecesFilter.fill("1500");
    await expect(page.locator(".item-card")).toHaveCount(1);
    await expect(page.locator(".item-card").filter({ hasText: "Big" })).toBeVisible();
  });

  test("Quick Add shows the chosen panels and the old path redirects", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    await loginViaUi(page, user.email, user.password);

    // Both panels by default.
    await page.getByRole("link", { name: "Quick Add" }).click();
    await expect(page.getByRole("heading", { name: "Quick Add" })).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Add by URL" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Scan or enter UPC" }),
    ).toBeVisible();

    // The old bookmarked path still lands on the hub.
    await page.goto("/scan");
    await expect(page).toHaveURL(/\/quick-add$/);

    // Settings picks the panels; the choice sticks on the hub.
    await page.goto("/settings");
    await page.getByRole("radio", { name: /add by url only/i }).check();
    await page.getByRole("link", { name: "Quick Add" }).click();
    await expect(
      page.getByRole("heading", { name: "Add by URL" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Scan or enter UPC" }),
    ).toHaveCount(0);

    // And back to both.
    await page.goto("/settings");
    await page.getByRole("radio", { name: /^both/i }).check();
    await page.getByRole("link", { name: "Quick Add" }).click();
    await expect(
      page.getByRole("heading", { name: "Scan or enter UPC" }),
    ).toBeVisible();
  });

  test("Quick Add's URL panel hands off to a prefilled add form", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    await loginViaUi(page, user.email, user.password);

    await page.getByRole("link", { name: "Quick Add" }).click();
    await page.getByLabel("Store URL").fill(FIXTURE_URL);
    await page.getByRole("button", { name: "Fetch details" }).click();

    // The add form opens with the pulled details — nothing retyped.
    await expect(page).toHaveURL(/\/items\/new$/);
    await expect(page.getByTestId("url-banner")).toBeVisible();
    await expect(page.getByLabel("Brand *")).toHaveValue("Fixture Puzzles");
    await expect(page.getByLabel("Title *")).toHaveValue("The Bookshop");
    await expect(page.getByLabel("Pieces *")).toHaveValue("1000");
  });

  test("the admin area lists accounts and flags admins", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    await loginViaUi(page, user.email, user.password);
    // Regular puzzlers never see the admin area.
    await expect(page.getByRole("link", { name: "Admin" })).toHaveCount(0);
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();

    await page.getByRole("button", { name: "Log out" }).click();
    await loginViaUi(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await openAdminTab(page, "Accounts");

    // The account list shows both users; the owner's own row has no
    // toggle. New accounts sort last, so on the shared e2e database the
    // row would sit at the extreme bottom of a very long list — search
    // narrows to it first, the way an admin works a long list anyway.
    await expect(page.getByRole("heading", { name: "Accounts" })).toBeVisible();
    await page.getByLabel("Search accounts by email").fill(user.email);
    await page.getByRole("button", { name: "Search" }).click();
    const row = page.locator(".admin-user-row").filter({ hasText: user.email });
    await expect(row).toBeVisible();
    await expect(row.getByText("User", { selector: ".badge" })).toBeVisible();

    // Promote, then demote — the badge follows. Force-click: the action
    // buttons land at the page's bottom edge once the list is narrowed,
    // and on the mobile project the hit-test can race the scroll commit;
    // the badge assertions still prove each action ran.
    await row.getByRole("button", { name: "Make admin" }).click({ force: true });
    await expect(row.getByText("Admin", { selector: ".badge" })).toBeVisible();
    await row.getByRole("button", { name: "Revoke admin" }).click({ force: true });
    await expect(row.getByText("User", { selector: ".badge" })).toBeVisible();
  });

  test("feedback travels from the header box to the superuser's review", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const marker = `A calendar view ${Math.random().toString(36).slice(2, 7)}`;
    await loginViaUi(page, user.email, user.password);

    // One tap from anywhere: describe and send.
    await page.getByRole("button", { name: "Feedback" }).click();
    await page
      .getByLabel("What is this about?")
      .selectOption("question");
    await page.getByLabel("Tell us more").fill(marker);
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Thank you!")).toBeVisible();
    await page.getByRole("button", { name: "Done" }).click();

    // The superuser reviews it in the admin area and can clear it. The
    // tabs keep the page light — only the feedback card is mounted.
    await page.getByRole("button", { name: "Log out" }).click();
    await loginViaUi(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await openAdminTab(page, "Feedback");
    const entry = page.locator(".feedback-entry").filter({ hasText: marker });
    await expect(entry).toBeVisible();
    await expect(entry).toContainText(user.email);
    await entry.getByRole("button", { name: "Remove" }).click();
    await expect(entry).toHaveCount(0);
  });
});
