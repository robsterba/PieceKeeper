import { expect, test, type Page } from "@playwright/test";
import { ADMIN_EMAIL, ADMIN_PASSWORD, ensureAdmin } from "./helpers";

// v0.12.0 acceptance: the admin Integrations card reads the deployment's
// real wiring — provider chain, sidecar corpus, worker heartbeat, cached
// enrichment — and the live check exercises the free sidecar path end to
// end. The e2e stack runs LOOKUP_PROVIDERS=["http"] with the lookup sidecar
// booted, so the serper check (and its credit cost) is absent here.

async function loginViaUi(page: Page): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(ADMIN_EMAIL);
  await page.getByLabel("Password").fill(ADMIN_PASSWORD);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

test.describe("v0.12.0 admin integrations", () => {
  test("the card reads the live deployment and the free check passes", async ({
    page,
    request,
  }) => {
    await ensureAdmin(request);
    await loginViaUi(page);

    await page.getByRole("link", { name: "Admin" }).click();
    await expect(page.getByRole("heading", { name: "Integrations" })).toBeVisible();

    // The provider chain as this stack runs it: "http" (the sidecar).
    await expect(
      page.locator(".badge", { hasText: "http" }).first(),
    ).toHaveClass(/badge-completed/);

    // The sidecar is reachable with its boot-imported corpus; its upstream
    // chain (UPCitemdb keyless) is reported by the sidecar itself.
    await expect(
      page.locator(".badge", { hasText: "reachable" }),
    ).toHaveClass(/badge-completed/);
    await expect(page.getByText(/barcodes · \d+ cached misses/)).toBeVisible();
    await expect(page.locator(".badge", { hasText: "upcitemdb" })).toBeVisible();

    // The worker container heartbeats and its queue is visible.
    await expect(
      page.locator(".badge", { hasText: "alive" }),
    ).toHaveClass(/badge-completed/);
    await expect(page.getByText(/queue: \d+ waiting/)).toBeVisible();
    await expect(page.getByText(/\d+ barcodes checked/)).toBeVisible();

    // The live check exercises the free sidecar path; serper is not
    // configured in this stack, so no search credit is spent.
    await page.getByTestId("probe-run").click();
    await expect(page.getByText(/corpus holds \d+ rows/)).toBeVisible();
  });
});
