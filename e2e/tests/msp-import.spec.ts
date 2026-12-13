import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.15 acceptance (MySpeedPuzzling import): link a personal access token,
// preview the account's results, import them as completions — tagged speed
// by choice, untimed as casual — and re-running is a no-op. Everything runs
// against the built-in fixture API (MSP_BASE_URL=http://api:8000/msp-fixture,
// MSP_FIXTURE_ENABLED=true in the compose e2e stack) — never the real site.
// Each project (desktop, mobile) uses its own fresh user: the msp link and
// the imported completions belong to the user, so sharing a user across
// projects would leave the second run already linked and deduped.

const SUPERUSER_EMAIL = "e2e-admin@example.com";
const SUPERUSER_PASSWORD = "correct-horse-battery";
const FIXTURE_TOKEN = "msp_pat_fixture";

interface TestUser {
  email: string;
  password: string;
  accessToken: string;
}

async function ensureSuperuser(request: APIRequestContext): Promise<void> {
  // Idempotent: registers only if absent. Keeps "first registrant becomes
  // superuser" deterministic even when this spec runs in isolation.
  await request.post("/api/v1/auth/register", {
    data: { email: SUPERUSER_EMAIL, password: SUPERUSER_PASSWORD },
  });
}

async function registerTestUser(
  request: APIRequestContext,
): Promise<TestUser> {
  const email = `e2e-msp-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "speed-puzzler-one";
  const registered = await request.post("/api/v1/auth/register", {
    data: { email, password },
  });
  expect(registered.ok()).toBeTruthy();
  const login = await request.post("/api/v1/auth/login", {
    data: { email, password },
  });
  expect(login.ok()).toBeTruthy();
  return {
    email,
    password,
    accessToken: ((await login.json()) as { access_token: string })
      .access_token,
  };
}

async function loginViaUi(page: Page, user: TestUser): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

test("link MySpeedPuzzling, import results, and import again as a no-op", async ({
  page,
  request,
}) => {
  await ensureSuperuser(request);
  const user = await registerTestUser(request);
  await loginViaUi(page, user);

  // The settings panel: a bad token is refused, the fixture token links.
  await page.goto("/settings");
  const panel = page.getByTestId("msp-panel");
  await expect(panel).toBeVisible();

  await page.getByTestId("msp-token-input").fill("msp_pat_wrong");
  await page.getByTestId("msp-link").click();
  await expect(panel.getByRole("alert")).toContainText("rejected", { ignoreCase: true });

  await page.getByTestId("msp-token-input").fill(FIXTURE_TOKEN);
  await page.getByTestId("msp-link").click();
  await expect(panel.getByTestId("msp-linked-as")).toContainText("Fixture Puzzler");

  // Preview: the fixture account has 4 results; the unfinished competition
  // round is greyed out with its reason, the rest are selected by default.
  await page.getByTestId("msp-load-results").click();
  const preview = page.getByTestId("msp-preview");
  await expect(preview).toBeVisible();
  await expect(preview.getByText("Cobblestone Harbor")).toBeVisible();
  await expect(preview.getByText("Sunny Meadow")).toBeVisible();
  await expect(preview.getByText("unfinished competition round")).toBeVisible();
  await expect(page.getByTestId("msp-import")).toHaveText(/Import selected \(3\)/);

  // Import (speed tag by default): three completions land.
  await page.getByTestId("msp-import").click();
  await expect(panel.getByRole("status")).toContainText("Imported 3 completions");

  // The collection carries the solved puzzles as completed copies.
  await page.getByRole("link", { name: "Collection" }).first().click();
  await expect(page.getByText("Cobblestone Harbor")).toBeVisible();
  await expect(page.getByText("Winter Village")).toBeVisible();

  // API view: modes, group sizes, and dedupe provenance.
  const completions = await request.get("/api/v1/completions", {
    headers: { Authorization: `Bearer ${user.accessToken}` },
  });
  const rows = (await completions.json()) as {
    active_seconds: number;
    mode: string;
    group_size: number;
    notes: string | null;
  }[];
  expect(rows).toHaveLength(3);
  const timed = rows.find((row) => row.active_seconds === 3600);
  expect(timed?.mode).toBe("speed");
  expect(timed?.group_size).toBe(1);
  const relax = rows.find((row) => row.active_seconds === 0);
  expect(relax?.mode).toBe("casual");
  const duo = rows.find((row) => row.group_size === 2);
  expect(duo?.notes).toContain("Table Two");

  // Re-running the preview: everything is already here; nothing to select.
  await page.goto("/settings");
  await page.getByTestId("msp-load-results").click();
  await expect(page.getByTestId("msp-preview")).toContainText("3 already here");
  await expect(page.getByTestId("msp-import")).toBeDisabled();

  // The speed dashboard counts the imported timed solve as a speed record.
  await page.getByRole("link", { name: "Speed" }).first().click();
  await expect(page.getByText(/1h/).first()).toBeVisible();
});
