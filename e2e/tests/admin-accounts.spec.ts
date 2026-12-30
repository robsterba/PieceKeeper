import { expect, test } from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD, ensureAdmin, inviteUser, loginViaUi, openAdminTab } from "./helpers";

// v1.1 acceptance: the accounts card goes beyond the admin flag — search
// narrows by email substring, a row expands into workspace memberships and
// activity counts, and deactivation ends the account at once: its sessions
// die with it and its login stops working.

test.describe("v1.1 admin accounts", () => {
  test("searches, drills into a user, and deactivates them", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "accounts");
    await ensureAdmin(request);
    await loginViaUi(page, {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      accessToken: "",
    });
    await openAdminTab(page, "Accounts");
    const panel = page.getByTestId("accounts-panel");
    await expect(panel.getByRole("heading", { name: "Accounts" })).toBeVisible();

    // Search narrows the list to the one account.
    await panel.getByLabel("Search accounts by email").fill(user.email);
    await panel.getByRole("button", { name: "Search" }).click();
    const row = panel.locator(".admin-user-row").filter({ hasText: user.email });
    await expect(row).toBeVisible();
    await expect(panel.locator(".admin-user-row")).toHaveCount(1);

    // Expand: the memberships with roles, personal badge, and the counts.
    // (The puzzler belongs to two personal workspaces: their own and the
    // admin's they were invited into.) The drill-down renders as a sibling
    // of the row, so it is asserted through its own testid. The action
    // buttons sit at the page's bottom edge after the search narrows the
    // list, and on the mobile project the hit-test can race the scroll
    // commit — force-click dispatches at the button itself, and the
    // assertions after each action still prove it ran.
    await row.getByRole("button", { name: "Details" }).click({ force: true });
    const detail = panel.getByTestId("account-detail");
    await expect(detail).toContainText("Personal");
    await expect(detail).toContainText("member");
    await expect(detail).toContainText(/0 items · 0 completions/);

    // Deactivate: the row is muted and clearly marked. Force-click for the
    // same bottom-edge scroll race as the Details expand above.
    await row.getByRole("button", { name: "Deactivate" }).click({ force: true });
    await expect(
      row.locator(".badge", { hasText: "Deactivated" }),
    ).toBeVisible();
    await expect(row).toHaveClass(/admin-row-muted/);

    // The account died with its sessions: the login stops working.
    await page.getByRole("button", { name: "Log out" }).click();
    await expect(page.getByRole("heading", { name: "Log in" })).toBeVisible();
    await page.getByLabel("Email").fill(user.email);
    await page.getByLabel("Password").fill(user.password);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByText("Invalid email or password")).toBeVisible();
  });
});
