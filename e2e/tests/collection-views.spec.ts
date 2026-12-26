import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.3.0/v0.9.0 acceptance: the collection opens as an image-forward
// grid, an entry without an image shows a placeholder, the minimized
// covers grid (image + completed check) stays one tap away, and the choice
// survives a reload (localStorage).

const ADMIN_EMAIL = "e2e-admin@example.com";
const ADMIN_PASSWORD = "correct-horse-battery";

// Inline SVG data URL: renders offline, no external host needed.
const BOX_IMAGE =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='300'%3E%3Crect width='100%25' height='100%25' fill='%232F587F'/%3E%3Ccircle cx='200' cy='150' r='60' fill='%23F5F8FA'/%3E%3C/svg%3E";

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

  const email = `e2e-views-${Date.now()}-${Math.random()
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

test.describe("v0.9.0 collection views", () => {
  test("grid shows images clearly, covers stays minimal, and the choice persists", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const withImage = `Fresco ${Math.random().toString(36).slice(2, 7)}`;
    const withoutImage = `Plains ${Math.random().toString(36).slice(2, 7)}`;
    const solved = `Summit ${Math.random().toString(36).slice(2, 7)}`;
    for (const [title, imageUrl, status] of [
      [withImage, BOX_IMAGE, "unopened"],
      [withoutImage, null, "unopened"],
      [solved, BOX_IMAGE, "completed"],
    ] as const) {
      const added = await request.post("/api/v1/collection/items", {
        headers: { Authorization: `Bearer ${user.accessToken}` },
        data: {
          puzzle: {
            brand: "Ravensburger",
            title,
            piece_count: 1000,
            image_url: imageUrl,
          },
          status,
          missing_pieces: 0,
          tags: [],
        },
      });
      expect(added.ok()).toBeTruthy();
    }

    await loginViaUi(page, user);

    // Grid is the default: the box image and the no-image placeholder both
    // render in their fixed frames.
    const img = page.getByRole("img", { name: new RegExp(withImage) });
    await expect(img).toBeVisible();
    await expect(img).toHaveAttribute("src", BOX_IMAGE);
    await expect(
      page
        .locator(".item-card")
        .filter({ hasText: withoutImage })
        .getByText("No image"),
    ).toBeVisible();

    // Switch to the minimized covers grid: images stay, text disappears,
    // and only the solved puzzle carries the completed badge.
    await page.getByRole("button", { name: "Covers" }).click();
    await expect(page.locator(".mini-card")).toHaveCount(3);
    await expect(
      page.getByRole("img", { name: new RegExp(withImage) }),
    ).toBeVisible();
    await expect(page.getByText(withImage)).toHaveCount(0);
    // The solved tile carries the check; the others carry nothing.
    await expect(
      page.locator(".mini-card").filter({ has: page.locator(".mini-card-badge") }),
    ).toHaveCount(1);
    await expect(page.locator(".mini-card-badge")).toHaveAttribute(
      "aria-label",
      "Completed",
    );
    await expect(
      page.locator(".mini-card").filter({ hasText: "No image" }),
    ).toHaveCount(1);

    // The choice survives a reload.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
    await expect(page.locator(".mini-card")).toHaveCount(3);
    await expect(page.getByRole("button", { name: "Covers" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // And switching back restores the full grid.
    await page.getByRole("button", { name: "Grid" }).click();
    await expect(img).toBeVisible();
    await expect(page.getByText(withImage)).toBeVisible();
  });
});

// ---- Per-page count (v0.21) --------------------------------------------------

test.describe("Collection page size", () => {
  test("the per-page choice pages the grid and persists", async ({ page, request }) => {
    const user = await inviteUser(request);

    // Thirty puzzles: one page at the default 48, two at 24.
    for (let i = 0; i < 30; i++) {
      const added = await request.post("/api/v1/collection/items", {
        headers: { Authorization: `Bearer ${user.accessToken}` },
        data: {
          puzzle: {
            brand: "Pagination Brand",
            title: `Pager Puzzle ${String(i).padStart(2, "0")}`,
            piece_count: 500,
          },
          status: "unopened",
        },
      });
      expect(added.ok()).toBeTruthy();
    }

    await loginViaUi(page, user);

    // One page at the default: the count and the select, no pager.
    await expect(page.getByText("30 puzzles")).toBeVisible();
    await expect(page.getByTestId("page-size")).toHaveValue("48");
    expect(await page.getByRole("button", { name: "Previous" }).count()).toBe(0);

    // Shrinking to 24 brings the pager back.
    await page.getByTestId("page-size").selectOption("24");
    await expect(page.getByText("Page 1 of 2")).toBeVisible();
    await page.getByRole("button", { name: "Next" }).click();
    await expect(page.getByText("Page 2 of 2")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next" })).toBeDisabled();

    // The choice survives a reload (page 1 again; the offset is not kept).
    await page.reload();
    await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
    await expect(page.getByTestId("page-size")).toHaveValue("24");
    await expect(page.getByText("Page 1 of 2")).toBeVisible();

    // Widening past the count collapses back to a single page.
    await page.getByTestId("page-size").selectOption("96");
    await expect(page.getByText("30 puzzles")).toBeVisible();
    expect(await page.getByRole("button", { name: "Previous" }).count()).toBe(0);
  });
});
