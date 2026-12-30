import { expect, test } from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD, ensureAdmin, inviteUser, loginViaUi, marker } from "./helpers";

// v1.1 acceptance: the admin Shares card lists every public link on the
// instance — whose workspace it exposes and whether it still resolves — and
// revoking one kills the public page immediately. The spec arranges the
// link through the API as an ordinary puzzler would.

test.describe("v1.1 admin shares", () => {
  test("lists a live link and revoking kills the public page", async ({
    page,
    request,
    browser,
  }) => {
    const owner = await inviteUser(request, "shares");
    await ensureAdmin(request);
    const title = marker("Sunset Cliffs");

    // Arrange: an item in the owner's personal workspace, then a share
    // link exposing it.
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      data: {
        puzzle: { brand: "Educa", title, piece_count: 500 },
        status: "unopened",
        missing_pieces: 0,
        tags: [],
      },
    });
    expect(added.ok()).toBeTruthy();
    const workspaces = await request.get("/api/v1/workspaces", {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
    });
    const personal = (
      (await workspaces.json()) as { id: string; is_personal: boolean }[]
    ).find((w) => w.is_personal);
    const created = await request.post("/api/v1/share", {
      headers: { Authorization: `Bearer ${owner.accessToken}` },
      data: { workspace_id: personal!.id, kind: "collection" },
    });
    expect(created.ok()).toBeTruthy();
    const token = ((await created.json()) as { token: string }).token;

    // The public page resolves before the admin touches it.
    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    await publicPage.goto(`/share/${token}`);
    await expect(publicPage.getByRole("heading", { name: "Shared collection" })).toBeVisible();
    await expect(publicPage.getByText(title)).toBeVisible();

    // The admin card lists the link live, owned by its creator. The badges
    // are asserted through the .badge class: the workspace name can contain
    // the same word ("…'s Collection"), so text queries alone are ambiguous.
    await loginViaUi(page, {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      accessToken: "",
    });
    await page.getByRole("link", { name: "Admin" }).click();
    const panel = page.getByTestId("shares-panel");
    await expect(panel.getByRole("heading", { name: "Shares" })).toBeVisible();
    const row = panel.locator(".admin-user-row").filter({ hasText: owner.email });
    await expect(row).toBeVisible();
    await expect(row.locator(".badge", { hasText: "collection" })).toBeVisible();
    await expect(row.locator(".badge", { hasText: "Live" })).toBeVisible();

    // Revoke: the row flips to revoked and mutes.
    await row.getByRole("button", { name: "Revoke" }).click();
    await expect(row.locator(".badge", { hasText: "Revoked" })).toBeVisible();
    await expect(row).toHaveClass(/admin-row-muted/);

    // The public view is gone.
    await publicPage.reload();
    await expect(publicPage.getByText("Link unavailable")).toBeVisible();
    await publicContext.close();
  });
});
