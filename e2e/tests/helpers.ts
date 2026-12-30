import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Shared auth scaffolding for the e2e suite. Every spec used to carry its
 * own copy of the admin/invite/login boilerplate; the suite runs against
 * one compose stack (workers: 1), so one shared module serves them all.
 *
 * The admin account is shared across specs: the first register call creates
 * it, later ones are expected to fail and are ignored — only the login is
 * asserted.
 */

export const ADMIN_EMAIL = "e2e-admin@example.com";
export const ADMIN_PASSWORD = "correct-horse-battery";

/** 1x1 red PNG: decodes server-side, resizes client-side, no external file. */
export const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

export interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

/** The instance owner (first account on a fresh database): register then
 * log in, returning the access token. Re-registration is a no-op. */
export async function ensureAdmin(request: APIRequestContext): Promise<string> {
  await request.post("/api/v1/auth/register", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const login = await request.post("/api/v1/auth/login", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBeTruthy();
  return ((await login.json()) as { access_token: string }).access_token;
}

/** Mint an invite token for the admin's personal workspace. */
export async function mintInvite(request: APIRequestContext, adminToken: string): Promise<string> {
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
  return ((await invite.json()) as { token: string }).token;
}

/** Register (optionally with an invite token) and log in a fresh user. The
 * prefix rides in the email local part so failures name their spec. */
export async function registerUser(
  request: APIRequestContext,
  prefix: string,
  inviteToken?: string,
): Promise<UserCast> {
  const email = `e2e-${prefix}-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-two";
  const registered = await request.post("/api/v1/auth/register", {
    data: inviteToken ? { email, password, invite_token: inviteToken } : { email, password },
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

/** Convenience: admin + invite + registration in one call. */
export async function inviteUser(
  request: APIRequestContext,
  prefix: string,
): Promise<UserCast> {
  const adminToken = await ensureAdmin(request);
  const token = await mintInvite(request, adminToken);
  return registerUser(request, prefix, token);
}

/** Log in through the UI and wait for the collection page. */
export async function loginViaUi(page: Page, user: UserCast): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

/** Unique-ish human-readable marker for data created by a test. */
export function marker(prefix: string): string {
  return `${prefix} ${Math.random().toString(36).slice(2, 7)}`;
}

/** Open the admin area on one of its tabs (v1.1.1): the sections live on
 * tabs — Overview, Catalog, Accounts, Shares, Integrations, Feedback —
 * and clicking exercises the switch the way an admin does. */
export async function openAdminTab(page: Page, name: string): Promise<void> {
  await page.goto("/admin");
  await page.getByRole("tab", { name }).click();
  await expect(page.getByRole("tab", { name })).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

/** A fresh EAN-style barcode no catalog entry has. */
export function uniqueBarcode(): string {
  return `4${Date.now()}${Math.random().toString(10).slice(2, 6)}`;
}
