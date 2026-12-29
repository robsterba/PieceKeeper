import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, type APIRequestContext, test } from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD, ensureAdmin } from "./helpers";

// Phase 0 acceptance: compose up gives a running app with login; both themes
// render; register/login/theme flows work on desktop and 375px mobile.
//
// Tests arrange state via the API (Playwright `request`) and drive the UI for
// what is under test, so each project can run standalone and in any order.

// The repo-root VERSION file is the single source of truth for the app
// version (the image bakes it in and the API serves it to the badge), so the
// badge is asserted against the file — a hardcoded string would go stale on
// every release bump.
const APP_VERSION = readFileSync(
  fileURLToPath(new URL("../../VERSION", import.meta.url)),
  "utf-8",
).trim();

async function mintInvite(request: APIRequestContext): Promise<string> {
  const accessToken = await ensureAdmin(request);
  const workspaces = await request.get("/api/v1/workspaces", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const list = (await workspaces.json()) as { id: string; is_personal: boolean }[];
  const personal = list.find((w) => w.is_personal);
  const invite = await request.post("/api/v1/invites", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { workspace_id: personal!.id, role: "member" },
  });
  expect(invite.ok()).toBeTruthy();
  return ((await invite.json()) as { token: string }).token;
}

test("unauthenticated visitors land on the login page", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
});

test("log in, switch themes, log out, log back in", async ({ page, request }) => {
  await ensureAdmin(request);

  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();

  // Logged in: home page with the app header and version badge.
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
  await expect(page.locator(".app-title")).toHaveText("PieceKeeper");
  await expect(page.locator(".version-badge")).toHaveText(`v${APP_VERSION}`);

  // Theme: starts light (fresh profile), toggle flips to the preferred dark
  // variant and persists across reloads (spec §10).
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  // Settings: preferred dark variant applies immediately.
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("radio", { name: "AMOLED Black" }).check();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "amoled");

  // Back to light via the header toggle (never dark <-> amoled cycling).
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Logout.
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login$/);

  // Log back in with the same credentials.
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
});

test("register with an invite token, then log in again after logout", async ({
  page,
  request,
}) => {
  const inviteToken = await mintInvite(request);
  // Unique per run, project, and retry attempt: the compose DB outlives a
  // test invocation, so a fixed email would collide with the previous run
  // ("already exists"), and a retried run must not collide with its own
  // failed attempt either.
  const email = `e2e-${test.info().project.name}-${Date.now()}${test.info().retry}@example.com`;

  await page.goto("/register");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("longenough123");
  await page.getByLabel("Invite token").fill(inviteToken);
  await page.getByRole("button", { name: "Register" }).click();

  // Registration logs the new user in and lands on home.
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
  await expect(page.locator(".version-badge")).toHaveText(`v${APP_VERSION}`);

  // Theme toggle works for the new user too.
  await page.getByTestId("theme-toggle").click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  // Logout and log back in through the UI.
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("longenough123");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
});

test("sign up without an invite code", async ({ page }) => {
  // Open registration is the default: a name, email, and password are all
  // an account needs. Invite tokens exist to join a family/shared catalog.
  const email = `e2e-${test.info().project.name}-${Date.now()}${test.info().retry}@example.com`;

  await page.goto("/register");
  await page.getByLabel("Name").fill("Robin");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("longenough123");
  await page.getByRole("button", { name: "Register" }).click();

  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
  await expect(page.locator(".version-badge")).toHaveText(`v${APP_VERSION}`);
});

test("login rejects a wrong password with a friendly error", async ({
  page,
  request,
}) => {
  await ensureAdmin(request);
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill("not-the-password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("alert")).toHaveText("Invalid email or password");
});
