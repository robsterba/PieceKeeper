import { expect, test, type APIRequestContext } from "@playwright/test";
import { ensureAdmin, loginViaUi, type UserCast } from "./helpers";

// v0.7.0 acceptance (build brief: add-by-url): paste a store product link,
// get the add form prefilled as an unverified hint, save it — typically to
// the wishlist. A miss is a normal outcome and never blocks manual entry,
// and a store-published EAN composes with the barcode pipeline exactly like
// a scan. All tests run against the local fixture store page served by the
// api container itself (never a real store): the compose e2e stack sets
// URL_LOOKUP_ALLOW_PRIVATE_TARGETS=true for exactly this purpose.

const FIXTURE_URL = "http://api:8000/url-fixture-store.html";
const FIXTURE_BARCODE = "4005556123456";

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

  const email = `e2e-url-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "paste-and-prefill";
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

test.describe("v0.7.0: add a puzzle by store URL", () => {
  test("a pasted store link prefills the add form and saves to wishlist", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    await loginViaUi(page, user);

    await page.goto("/items/new");
    await page.getByTestId("store-url").fill(FIXTURE_URL);
    await page.getByTestId("fetch-url").click();

    // The banner appears; its text depends on whether the catalog already
    // knows this EAN (mobile re-runs after desktop created it), so the
    // assertion stays on the prefill itself.
    await expect(page.getByTestId("url-banner")).toBeVisible();
    await expect(page.getByLabel("Brand *")).toHaveValue("Fixture Puzzles");
    await expect(page.getByLabel("Title *")).toHaveValue("The Bookshop");
    await expect(page.getByLabel("Pieces *")).toHaveValue("1000");
    await expect(page.getByLabel("Barcode")).toHaveValue(FIXTURE_BARCODE);
    await expect(page.getByLabel("Artist")).toHaveValue("Aimee Stewart");
    // Found at a store: wishlist is the natural landing status.
    await expect(page.getByLabel("Status")).toHaveValue("wishlist");

    await page.getByRole("button", { name: "Add to collection" }).click();
    await expect(page.getByRole("heading", { name: "The Bookshop" })).toBeVisible();
    // The save created the catalog entry via barcode dedupe; the item keeps
    // the extracted EAN and the wishlist landing status.
    await expect(page.locator(".detail-grid")).toContainText(FIXTURE_BARCODE);
    await expect(page.getByLabel("Status")).toHaveValue("wishlist");
  });

  test("pasting the same link again surfaces the catalog match", async ({
    page,
    request,
  }) => {
    // The first test's save created the catalog entry (dedupe by barcode),
    // so the same link now resolves through the barcode pipeline.
    const user = await inviteUser(request);
    await loginViaUi(page, user);

    await page.goto("/items/new");
    await page.getByTestId("store-url").fill(FIXTURE_URL);
    await page.getByTestId("fetch-url").click();

    await expect(page.getByTestId("url-banner")).toHaveText(
      /matched a catalog entry: fixture puzzles — the bookshop/i,
    );
    await expect(page.getByLabel("Title *")).toHaveValue("The Bookshop");
  });

  test("a link that is not a product page reports a friendly miss", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    await loginViaUi(page, user);

    await page.goto("/items/new");
    // The OpenAPI document is JSON, not a product page: a graceful miss.
    await page.getByTestId("store-url").fill("http://api:8000/api/openapi.json");
    await page.getByTestId("fetch-url").click();

    await expect(page.getByTestId("url-banner")).toHaveText(
      /that link is not a product page/i,
    );
    // Manual entry is unaffected: the form still saves normally.
    await page.getByLabel("Brand *").fill("Ravensburger");
    await page.getByLabel("Title *").fill("Blossom Bounty");
    await page.getByLabel("Pieces *").fill("500");
    await page.getByRole("button", { name: "Add to collection" }).click();
    await expect(page.getByRole("heading", { name: "Blossom Bounty" })).toBeVisible();
  });
});
