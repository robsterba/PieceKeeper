import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.23 acceptance: multi-puzzle packages. One retail box, several distinct
// puzzles: shared box facts (barcode, image, brand, title), one catalog row
// and one collection item per member — so each puzzle lives its own
// lifecycle. The add form builds the box in one save, and the duplicate
// guard recognizes a pack barcode and offers the pack flow.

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
  const email = `e2e-pack-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-two";
  const registered = await request.post("/api/v1/auth/register", {
    data: {
      email,
      password,
      invite_token: ((await invite.json()) as { token: string }).token,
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
    accessToken: ((await login.json()) as { access_token: string })["access_token"],
  };
}

async function addPack(
  request: APIRequestContext,
  token: string,
  payload: Record<string, unknown>,
): Promise<{ id: string }[]> {
  const added = await request.post("/api/v1/collection/items/pack", {
    headers: { Authorization: `Bearer ${token}` },
    data: payload,
  });
  expect(added.ok()).toBeTruthy();
  return ((await added.json()) as { items: { id: string }[] }).items;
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

test.describe("Multi-puzzle packages (v0.23)", () => {
  test("a box lands as one card per puzzle, linked as a set", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Box Set");
    const barcode = `PK${Date.now().toString(36)}${Math.random()
      .toString(36)
      .slice(2, 6)}`;

    await loginViaUi(page, user);
    await page.goto("/items/new");
    await page.getByLabel("Brand *").fill("PackBrand");
    await page.getByLabel("Title *").fill(title);
    await page.getByLabel("Barcode").fill(barcode);
    await page
      .getByRole("checkbox", { name: /contains multiple puzzles/i })
      .click();
    await page.getByLabel("Pieces for puzzle 1").fill("500");
    await page.getByLabel("Name for puzzle 1").fill("Cow");
    await page.getByLabel("Pieces for puzzle 2").fill("500");
    await page.getByLabel("Name for puzzle 2").fill("Pig");
    await page.getByRole("button", { name: /add another puzzle/i }).click();
    await page.getByLabel("Pieces for puzzle 3").fill("1000");
    await page.getByLabel("Name for puzzle 3").fill("Barn");
    await page.getByRole("button", { name: /add to collection/i }).click();

    // The whole box arrives in one save — with a head count.
    await expect(
      page.getByText("Added 3 puzzles to your collection."),
    ).toBeVisible();
    const cards = page.locator(".item-card", { hasText: title });
    await expect(cards).toHaveCount(3);
    await expect(cards.filter({ hasText: "Cow" })).toHaveCount(1);
    await expect(cards.filter({ hasText: "Barn" })).toHaveCount(1);

    // The catalog holds one member row per puzzle, box facts shared.
    const listed = await request.get("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      params: { q: title },
    });
    const body = (await listed.json()) as {
      total: number;
      items: {
        id: string;
        puzzle: {
          pack_index: number;
          pack_size: number;
          pack_label: string | null;
          piece_count: number;
          barcode: string | null;
        };
      }[];
    };
    expect(body.total).toBe(3);
    const sorted = [...body.items].sort(
      (a, b) => a.puzzle.pack_index - b.puzzle.pack_index,
    );
    expect(sorted.map((item) => item.puzzle.pack_index)).toEqual([1, 2, 3]);
    expect(sorted.map((item) => item.puzzle.pack_size)).toEqual([3, 3, 3]);
    expect(sorted.map((item) => item.puzzle.piece_count)).toEqual([500, 500, 1000]);
    expect(sorted.map((item) => item.puzzle.pack_label)).toEqual(["Cow", "Pig", "Barn"]);
    expect(new Set(sorted.map((item) => item.puzzle.barcode))).toEqual(
      new Set([barcode]),
    );

    // A member page knows its place in the box and links the rest.
    await page.goto(`/items/${sorted[1].id}`);
    await expect(page.getByTestId("pack-chip")).toHaveText("Part 2 of 3");
    await expect(page.getByText("Pig")).toBeVisible();
    const siblings = page.getByTestId("pack-siblings");
    await expect(siblings).toBeVisible();
    await expect(
      siblings.getByRole("link", { name: "Cow" }),
    ).toHaveAttribute("href", `/items/${sorted[0].id}`);
    await expect(
      siblings.getByRole("link", { name: "Barn" }),
    ).toHaveAttribute("href", `/items/${sorted[2].id}`);
  });

  test("each member lives its own lifecycle", async ({ page, request }) => {
    const user = await makeUser(request);
    const title = marker("Solo Box");
    const items = await addPack(request, user.accessToken, {
      pack: { brand: "PackBrand", title, barcode: null },
      members: [
        { piece_count: 500, label: "One" },
        { piece_count: 500, label: "Two" },
      ],
      status: "unopened",
    });

    // Solve the first member only.
    await loginViaUi(page, user);
    await page.goto(`/items/${items[0].id}/log`);
    await page.getByRole("button", { name: "Log completion" }).click();
    await page
      .getByTestId("reshelve-prompt")
      .getByRole("button", { name: "Skip" })
      .click();
    await expect(page.locator(".badge-completed")).toHaveText("Completed");

    // The sibling stayed on the shelf, untouched.
    await page.goto(`/items/${items[1].id}`);
    await expect(page.locator(".badge-unopened")).toHaveText("Unopened");

    // Stats count the member, not the box.
    await page.goto("/stats");
    await expect(page.getByText("puzzles completed")).toBeVisible();
    await expect(page.locator(".stat-value").first()).toHaveText("1");
    // pieces assembled — the member's own 500, not the box
    await expect(page.getByText("500", { exact: true })).toBeVisible();
  });

  test("the guard recognizes a pack barcode and offers the box", async ({
    page,
    request,
  }) => {
    const user = await makeUser(request);
    const title = marker("Guarded Box");
    const barcode = `PK${Date.now().toString(36)}${Math.random()
      .toString(36)
      .slice(2, 6)}`;
    await addPack(request, user.accessToken, {
      pack: { brand: "PackBrand", title, barcode },
      members: [
        { piece_count: 500, label: "Cow" },
        { piece_count: 500, label: "Pig" },
      ],
      status: "unopened",
    });

    await loginViaUi(page, user);
    await page.goto("/items/new");
    await page.getByLabel("Brand *").fill("PackBrand");
    await page.getByLabel("Title *").fill(title);
    await page.getByLabel("Pieces *").fill("500");
    await page.getByLabel("Barcode").fill(barcode);
    await page.getByRole("button", { name: /add to collection/i }).click();

    // A single cannot take a pack's barcode — the guard says which box it
    // is and offers the pack flow instead of "add anyway".
    const notice = page.getByTestId("duplicate-notice");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("This barcode is a 2-puzzle pack");
    await expect(page.getByRole("button", { name: /add anyway/i })).toHaveCount(0);

    await page.getByRole("button", { name: /add as a pack/i }).click();
    await expect(page.getByTestId("pack-editor")).toBeVisible();
    await expect(page.getByLabel("Pieces for puzzle 1")).toHaveValue("500");
    await expect(page.getByLabel("Pieces for puzzle 2")).toHaveValue("500");

    // Saving the deliberate second box asks once, then lands with the count.
    await page.getByRole("button", { name: /add to collection/i }).click();
    await expect(page.getByTestId("duplicate-notice")).toBeVisible();
    await page.getByRole("button", { name: /add anyway/i }).click();
    await expect(
      page.getByText("Added 2 puzzles to your collection."),
    ).toBeVisible();

    const listed = await request.get("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      params: { q: title },
    });
    expect(((await listed.json()) as { total: number }).total).toBe(4);
  });
});
