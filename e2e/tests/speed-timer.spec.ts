import { expect, test, type APIRequestContext } from "@playwright/test";
import { ensureAdmin, loginViaUi, type UserCast } from "./helpers";

// Phase 3 acceptance (plan §12): time a real solve across 2+ sittings, pause
// survives an app switch, the dashboard shows pieces/min correctly, and the
// collection home carries a live timer widget. The pause-survives-reload
// assertion is the point of server-authoritative timing (plan §7, §13): the
// event stream, not the tab, holds the truth.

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

  const email = `e2e-phase3-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "puzzle-times-three";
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

async function addItem(
  request: APIRequestContext,
  accessToken: string,
): Promise<{ id: string; title: string }> {
  const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;
  const response = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      puzzle: {
        brand: `Timer Brand ${marker}`,
        title: `Timer Puzzle ${marker}`,
        piece_count: 500,
      },
      status: "unopened",
    },
  });
  expect(response.ok()).toBeTruthy();
  const item = (await response.json()) as { id: string; puzzle: { title: string } };
  return { id: item.id, title: item.puzzle.title };
}

test.describe("Phase 3: speed puzzling", () => {
  test("a timed solve spans sittings, survives reload, and logs speed mode", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const item = await addItem(request, user.accessToken);
    await loginViaUi(page, user);

    // Sitting 1: pick the puzzle and start the server clock.
    await page.goto("/timer");
    await page.getByRole("button", { name: item.title }).click();
    await expect(page.getByTestId("timer-active")).toBeVisible();
    await expect(page.getByTestId("timer-active")).toContainText(item.title);

    // Pause, then "leave the app" (full reload): the timer must come back
    // paused at the exact same frozen elapsed time (server truth).
    await page.getByRole("button", { name: "Pause" }).click();
    await expect(page.getByTestId("timer-paused")).toBeVisible();
    const frozen = await page.getByTestId("timer-clock").textContent();
    await page.reload();
    await expect(page.getByTestId("timer-paused")).toBeVisible();
    await expect(page.getByTestId("timer-clock")).toHaveText(frozen ?? "");

    // Sitting 2: resume, watch the clock tick, then finish.
    await page.getByRole("button", { name: "Resume" }).click();
    await expect(page.getByTestId("timer-paused")).toBeHidden();
    const before = await page.getByTestId("timer-clock").textContent();
    await page.waitForTimeout(1600);
    const after = await page.getByTestId("timer-clock").textContent();
    expect(after).not.toBe(before); // the display advances while running

    await page.goto("/");
    await expect(page.getByTestId("active-timer-card")).toBeVisible();
    await expect(page.getByTestId("active-timer-card")).toContainText(item.title);
    await expect(page.getByTestId("active-timer-card")).toContainText("timing");

    await page.getByTestId("active-timer-card").getByRole("link", { name: "Open timer" }).click();
    await expect(page.getByTestId("timer-active")).toBeVisible();
    await page.getByRole("button", { name: "Finish" }).click();
    await page.getByLabel("Who solved it?").selectOption("2");
    await page.getByRole("button", { name: /Stop & log solve/ }).click();

    await expect(page.getByTestId("timer-done")).toBeVisible();
    await expect(page.getByTestId("timer-done")).toContainText(/pieces\/min/);
    await expect(page.getByTestId("timer-done")).toContainText("pair");

    // The completion is a speed-mode completion on the right item.
    const completions = await request.get("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
    });
    expect(completions.ok()).toBeTruthy();
    const list = (await completions.json()) as {
      item_id: string;
      mode: string;
      group_size: number;
      active_seconds: number;
    }[];
    const solve = list.find((c) => c.item_id === item.id);
    expect(solve?.mode).toBe("speed");
    expect(solve?.group_size).toBe(2);
    expect(solve?.active_seconds).toBeGreaterThan(0);
  });

  test("the speed dashboard shows records, scatter, and history", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const item = await addItem(request, user.accessToken);
    // Arrange a known speed solve: 500 pieces in 300s = 100 pieces/min, pair.
    const logged = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        item_id: item.id,
        finished_at: "2026-12-01",
        active_seconds: 300,
        mode: "speed",
        group_size: 2,
        notes: "edges first",
      },
    });
    expect(logged.ok()).toBeTruthy();
    await loginViaUi(page, user);

    await page.goto("/speed");
    await expect(page.getByRole("heading", { name: "Speed puzzling" })).toBeVisible();

    // Personal record for the 500-999 bucket: 100.0 pieces/min.
    const record = page.locator(".speed-record", { hasText: "500-999 pieces" });
    await expect(record).toBeVisible();
    await expect(record).toContainText("100.0");

    // Scatter point + history row with the pair chip and note.
    await expect(page.locator("circle.chart-point")).toHaveCount(1);
    const historyRow = page.locator(".speed-history-row", { hasText: item.title });
    await expect(historyRow).toBeVisible();
    await expect(historyRow).toContainText("pair");
    await expect(historyRow).toContainText("edges first");
  });

  test("discarding a timer logs no completion", async ({ page, request }) => {
    const user = await inviteUser(request);
    const item = await addItem(request, user.accessToken);
    await loginViaUi(page, user);

    await page.goto("/timer");
    await page.getByRole("button", { name: item.title }).click();
    await expect(page.getByTestId("timer-active")).toBeVisible();
    await page.getByRole("button", { name: "Discard" }).click();

    // Back to the picker, nothing logged.
    await expect(page.getByTestId("timer-pick-list")).toBeVisible();
    const completions = await request.get("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
    });
    expect((await completions.json()) as unknown[]).toHaveLength(0);
  });
});
