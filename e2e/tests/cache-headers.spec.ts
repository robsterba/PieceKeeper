import { expect, test } from "@playwright/test";

// v0.12.1 acceptance: the SPA shell and the service worker script revalidate
// on every load (Cache-Control: no-cache), so a deploy becomes visible on
// the next reload — from both the browser cache and the Cloudflare edge,
// which honors the header. Content-hashed assets keep default caching.

test.describe("v0.12.1 cache headers", () => {
  test("the shell and sw.js revalidate; hashed assets stay cacheable", async ({
    request,
  }) => {
    const shell = await request.get("/");
    expect(shell.ok()).toBeTruthy();
    expect(shell.headers()["cache-control"]).toBe("no-cache");

    const sw = await request.get("/sw.js");
    expect(sw.ok()).toBeTruthy();
    expect(sw.headers()["cache-control"]).toBe("no-cache");

    // A deep link serves the same shell with the same revalidation rule.
    const deepLink = await request.get("/admin");
    expect(deepLink.ok()).toBeTruthy();
    expect(deepLink.headers()["cache-control"]).toBe("no-cache");

    // Non-hashed public assets (no build hash in the name) keep default
    // caching — the icons never change content for a name.
    const icon = await request.get("/icons/icon-192.png");
    expect(icon.ok()).toBeTruthy();
    expect(icon.headers()["cache-control"]).toBeUndefined();
  });
});
