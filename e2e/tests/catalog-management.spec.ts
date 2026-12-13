import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.2.0 acceptance: catalog management. Verified community entries are
// locked for regular users (flag instead); an owner can fix their own
// unverified entry from the item page; a superuser can fix any entry —
// verified included — from the moderation panel.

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

  const email = `e2e-catalog-${Date.now()}-${Math.random()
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

async function loginViaUi(page: Page, user: {
  email: string;
  password: string;
}): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

function uniqueBarcode(): string {
  return `4${Date.now()}${Math.random().toString(10).slice(2, 6)}`;
}

function marker(prefix: string): string {
  return `${prefix} ${Math.random().toString(36).slice(2, 7)}`;
}

interface AddedItem {
  itemId: string;
  puzzleId: string;
}

async function addItem(
  request: APIRequestContext,
  token: string,
  title: string,
  barcode: string,
): Promise<AddedItem> {
  const added = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      puzzle: { brand: "Ravensburger", title, piece_count: 1000, barcode },
      status: "unopened",
      missing_pieces: 0,
      tags: [],
    },
  });
  expect(added.ok()).toBeTruthy();
  const body = (await added.json()) as { id: string; puzzle: { id: string } };
  return { itemId: body.id, puzzleId: body.puzzle.id };
}

test.describe("v0.2.0 catalog management", () => {
  test("a verified entry is locked for regular owners", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const adminToken = await ensureAdmin(request);
    const title = marker("Bastion");
    const { itemId, puzzleId } = await addItem(
      request,
      user.accessToken,
      title,
      uniqueBarcode(),
    );

    // Another puzzler (the admin) confirms the entry — it becomes a verified
    // community entry shared by everyone who owns the puzzle.
    const confirmed = await request.post(
      `/api/v1/catalog/puzzles/${puzzleId}/confirm`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(confirmed.ok()).toBeTruthy();

    await loginViaUi(page, user);
    await page.goto(`/items/${itemId}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText(/Verified community entry/)).toBeVisible();
    await expect(page.getByText(/Details are locked/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Edit catalog details" }),
    ).toHaveCount(0);
  });

  test("an owner can fix their own unverified entry from the item page", async ({
    page,
    request,
  }) => {
    // A regular owner, not the admin: items land in the invited user's own
    // workspace, keeping the shared admin workspace pristine for later specs.
    const user = await inviteUser(request);
    const title = marker("Teahouse");
    const { itemId } = await addItem(
      request,
      user.accessToken,
      title,
      uniqueBarcode(),
    );

    await loginViaUi(page, user);
    await page.goto(`/items/${itemId}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText(/Unverified entry/)).toBeVisible();

    await page.getByRole("button", { name: "Edit catalog details" }).click();
    await page.getByLabel("Brand *").fill("Educa");
    await page.getByLabel("Pieces *").fill("500");
    await page.getByRole("button", { name: "Save catalog entry" }).click();

    // The item reloads with the corrected catalog entry.
    await expect(page.getByText("Educa")).toBeVisible();
    await expect(page.getByText("500")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save catalog entry" }),
    ).toHaveCount(0);
  });

  test("a superuser can fix a verified entry from moderation", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const adminToken = await ensureAdmin(request);
    const title = marker("Cabin");
    const { puzzleId } = await addItem(
      request,
      user.accessToken,
      title,
      uniqueBarcode(),
    );
    const confirmed = await request.post(
      `/api/v1/catalog/puzzles/${puzzleId}/confirm`,
      { headers: { Authorization: `Bearer ${adminToken}` } },
    );
    expect(confirmed.ok()).toBeTruthy();

    await loginViaUi(page, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    // Instance tools live in the admin area (v0.9.2), not Settings.
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Moderation" })).toBeVisible();

    // Find the entry and fix its piece count in place. The catalog view
    // defaults to the unverified triage queue (v0.11.0), so switch to All
    // to reach this already-confirmed entry.
    await page.getByTestId("filter-all").click();
    await page.getByLabel("Search catalog entries").fill(title);
    const row = page.locator("li").filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row.getByText("Verified")).toBeVisible();

    await row.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Pieces *").fill("2000");
    await page.getByRole("button", { name: "Save catalog entry" }).click();

    // The row updates with the fix and the entry stays verified.
    await expect(row.getByText("2,000 pieces")).toBeVisible();
    await expect(row.getByText("Verified")).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Save catalog entry" }),
    ).toHaveCount(0);
  });

  test("a superuser can verify an unverified entry from the item page", async ({
    page,
    request,
  }) => {
    // The admin contributes their own entry; nobody else has confirmed it,
    // so the page offers the one-tap admin verification (v0.9.2).
    const adminToken = await ensureAdmin(request);
    const title = marker("Windmill");
    const { itemId } = await addItem(
      request,
      adminToken,
      title,
      uniqueBarcode(),
    );

    await loginViaUi(page, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    await page.goto(`/items/${itemId}`);
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText(/Unverified entry/)).toBeVisible();

    await page.getByRole("button", { name: "Verify catalog entry" }).click();

    // The entry flips to a verified community entry without leaving the page.
    await expect(page.getByText(/Verified community entry/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Verify catalog entry" }),
    ).toHaveCount(0);

    // Later specs log in as this admin and count their collection: remove
    // the item so the shared admin workspace stays pristine.
    const removed = await request.delete(`/api/v1/collection/items/${itemId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    expect(removed.ok()).toBeTruthy();
  });

  test("the unverified queue verifies in place and shows an entry's collections", async ({
    page,
    request,
  }) => {
    // v0.11.0: catalog management defaults to the unverified triage queue
    // with paging; verifying happens right in the row, and expanding an
    // entry lists the collections that reference it.
    const user = await inviteUser(request);
    const title = marker("Gondola");
    await addItem(request, user.accessToken, title, uniqueBarcode());

    await loginViaUi(page, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    await page.goto("/admin");

    // Default view: the unverified queue, not every entry.
    const row = page.locator("li").filter({ hasText: title });
    await expect(row).toBeVisible();
    await expect(row.getByText("Unverified")).toBeVisible();

    // One-tap verify: the entry flips and leaves the queue.
    await row.getByRole("button", { name: "Verify" }).click();
    await expect(row).toHaveCount(0);

    // In All it shows as verified, and expanding it lists the collections
    // that hold the puzzle — the blast radius of a trusted edit.
    await page.getByTestId("filter-all").click();
    const allRow = page.locator("li").filter({ hasText: title });
    await expect(allRow.getByText("Verified")).toBeVisible();
    await allRow.getByRole("button", { name: "Edit" }).click();
    await expect(allRow.getByText(/1 item/)).toBeVisible();
  });
});
