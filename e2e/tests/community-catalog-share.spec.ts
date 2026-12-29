import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { ensureAdmin, loginViaUi, uniqueBarcode, type UserCast } from "./helpers";

// Phase 4 acceptance (plan §12): two users scanning the same barcode converge
// on one verified catalog entry; a share link works logged out. As in
// scanning-offline-photos.spec.ts, the camera cannot decode in headless
// Chromium, so the scan flow is driven through the manual-entry field (the
// same pipeline §6).
// Contribution flows through the default personal workspace of each invited
// user, so the two scanners are non-contributors to each other's entries.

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

  const email = `e2e-phase4-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-four";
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

async function logoutViaUi(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
}

test.describe("Phase 4: community catalog", () => {
  test("two puzzlers scanning the same barcode converge on one verified entry", async ({
    page,
    request,
  }) => {
    const contributor = await inviteUser(request);
    const confirmer = await inviteUser(request);
    const barcode = uniqueBarcode();
    const marker = `Lantern Festival ${Math.random().toString(36).slice(2, 7)}`;

    // User A adds the puzzle with the barcode (community entry, unverified,
    // contributed by A's personal workspace).
    await loginViaUi(page, contributor);
    await page.goto(`/items/new?barcode=${barcode}`);
    await page.getByLabel("Brand *").fill("Cobble Hill");
    await page.getByLabel("Title *").fill(marker);
    await page.getByLabel("Pieces *").fill("750");
    await page.getByRole("button", { name: "Add to collection" }).click();
    await expect(page.getByRole("heading", { name: marker })).toBeVisible();
    await logoutViaUi(page);

    // User B scans the same barcode and sees the unverified community entry.
    await loginViaUi(page, confirmer);
    await page.getByRole("link", { name: "Quick Add" }).click();
    await page.getByTestId("manual-barcode").fill(barcode);
    await page.getByRole("button", { name: "Look up" }).click();

    await expect(page.getByText("Found a match")).toBeVisible();
    await expect(page.getByText(marker)).toBeVisible();
    await expect(page.getByText(/community entry — check the details/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Details look right — confirm" }),
    ).toBeVisible();

    // B confirms: the entry becomes a verified catalog entry for everyone.
    await page.getByRole("button", { name: "Details look right — confirm" }).click();
    await expect(
      page.getByText(/you verified this entry for every future scan/),
    ).toBeVisible();

    // Scan again: the same barcode now resolves as verified — convergence.
    await page.getByRole("button", { name: "Scan again" }).click();
    await page.getByTestId("manual-barcode").fill(barcode);
    await page.getByRole("button", { name: "Look up" }).click();
    await expect(page.getByText(/verified catalog entry/)).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Details look right — confirm" }),
    ).toHaveCount(0);
  });

  test("a confirmed entry is immutable — wrong data is flagged, not edited", async ({
    page,
    request,
  }) => {
    const contributor = await inviteUser(request);
    const confirmer = await inviteUser(request);
    const barcode = uniqueBarcode();
    const marker = `Harbor Fog ${Math.random().toString(36).slice(2, 7)}`;

    await loginViaUi(page, contributor);
    await page.goto(`/items/new?barcode=${barcode}`);
    await page.getByLabel("Brand *").fill("Ravensburger");
    await page.getByLabel("Title *").fill(marker);
    await page.getByLabel("Pieces *").fill("1000");
    await page.getByRole("button", { name: "Add to collection" }).click();
    await expect(page.getByRole("heading", { name: marker })).toBeVisible();
    await logoutViaUi(page);

    await loginViaUi(page, confirmer);
    await page.getByRole("link", { name: "Quick Add" }).click();
    await page.getByTestId("manual-barcode").fill(barcode);
    await page.getByRole("button", { name: "Look up" }).click();
    await page.getByRole("button", { name: "Details look right — confirm" }).click();
    await expect(
      page.getByText(/you verified this entry for every future scan/),
    ).toBeVisible();

    // A verified entry offers the flag path, never inline editing.
    await expect(page.getByRole("button", { name: "Fix details" })).toHaveCount(0);
    await page.getByRole("button", { name: "Flag it for review" }).click();
    await page
      .getByTestId("flag-reason")
      .fill("Piece count is 1500, not 1000 — checked the box");
    await page.getByRole("button", { name: "Send report" }).click();
    await expect(page.getByText(/a moderator will take a look/)).toBeVisible();
  });
});

test.describe("Phase 4: public share links", () => {
  test("a collection share link opens logged out and revoking kills it", async ({
    page,
    request,
    browser,
  }) => {
    const owner = await inviteUser(request);
    const marker = `Cliffside Sunset ${Math.random().toString(36).slice(2, 7)}`;

    // Arrange: an item in the owner's (personal) workspace.
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      data: {
        puzzle: { brand: "Educa", title: marker, piece_count: 500 },
        status: "unopened",
        missing_pieces: 0,
        tags: [],
      },
    });
    expect(added.ok()).toBeTruthy();

    // Owner creates a share link through the UI.
    await loginViaUi(page, owner);
    await page.getByRole("button", { name: "Share" }).first().click();
    await page.getByRole("button", { name: "Create link" }).click();
    const linkInput = page.getByLabel("Share link for", { exact: false });
    await expect(linkInput).toBeVisible();
    const shareUrl = await linkInput.inputValue();
    const token = shareUrl.split("/share/")[1];
    expect(token?.length ?? 0).toBeGreaterThan(20);

    // A fresh, unauthenticated browser context opens the link.
    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    await publicPage.goto(`/share/${token}`);
    await expect(publicPage.getByRole("heading", { name: "Shared collection" })).toBeVisible();
    await expect(publicPage.getByText(marker)).toBeVisible();
    await expect(publicPage.getByRole("link", { name: "Log in" })).toBeVisible();
    // Read-only: the shared card is not a link into the authenticated app.
    await expect(publicPage.getByRole("link", { name: marker })).toHaveCount(0);

    // Revoke: the public page stops resolving.
    await page.getByRole("button", { name: "Revoke" }).click();
    await page.getByText("Revoked").waitFor();
    await publicPage.reload();
    await expect(publicPage.getByText("Link unavailable")).toBeVisible();
    await expect(
      publicPage.getByText("This link is invalid or was revoked."),
    ).toBeVisible();
    await publicContext.close();
  });

});
