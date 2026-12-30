import { expect, test } from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD, ensureAdmin, inviteUser, loginViaUi, marker } from "./helpers";

// v1.1 acceptance: the admin Overview card reads the instance's real
// aggregates — counts with their splits, never who — and the top-10 lists
// rank catalog entries by community activity. The spec arranges one owned,
// solved puzzle so the "most completed" list has a row to show.

test.describe("v1.1 admin overview", () => {
  test("counts the instance and ranks the most-completed puzzles", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "overview");
    await ensureAdmin(request);
    const title = marker("Cliffside Sunset");

    // Arrange: one owned, solved puzzle for the invited puzzler.
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        puzzle: { brand: "Educa", title, piece_count: 500 },
        status: "unopened",
        missing_pieces: 0,
        tags: [],
      },
    });
    expect(added.ok()).toBeTruthy();
    const completion = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        item_id: ((await added.json()) as { id: string }).id,
        finished_at: new Date().toISOString().slice(0, 10),
        active_seconds: 900,
      },
    });
    expect(completion.ok()).toBeTruthy();

    await loginViaUi(page, {
      email: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      accessToken: "",
    });
    await page.getByRole("link", { name: "Admin" }).click();

    const panel = page.getByTestId("overview-panel");
    await expect(panel.getByRole("heading", { name: "Overview" })).toBeVisible();

    // The arranged activity shows up in the counts (verified/unverified
    // split rides along on the puzzle card).
    await expect(panel.getByTestId("stat-accounts").locator(".stat-value")).toHaveText(/[1-9]/);
    await expect(panel.getByTestId("stat-items").locator(".stat-value")).toHaveText(/[1-9]/);
    await expect(panel.getByTestId("stat-completions").locator(".stat-value")).toHaveText(/[1-9]/);
    await expect(panel.getByTestId("stat-puzzles")).toHaveText(/verified/);

    // The solved puzzle ranks in the most-completed top 10.
    await expect(panel.getByRole("heading", { name: "Most completed" })).toBeVisible();
    await expect(panel.getByText(title).first()).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Most owned" })).toBeVisible();
  });
});
