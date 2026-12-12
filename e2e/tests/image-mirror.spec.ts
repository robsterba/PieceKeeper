import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";

// v0.10.2 acceptance: external image mirroring. Entries added by URL keep
// the store's CDN image URL, which tracking protection (Firefox ETP, uBlock,
// Safari ITP) blocks for many users — and which the stored http scheme
// upgrade turns into dead links on http-only CDNs. PuzzleImage mirrors the
// image into local storage on first view and swaps to the same-origin URL.
// The e2e stack sets URL_LOOKUP_ALLOW_PRIVATE_TARGETS=true, so the api's
// own /logo.jpeg stands in for the CDN: it is stored scheme-upgraded as
// https (mixed-content rule), which is dead TLS inside the compose network,
// and the mirror's plain-http retry rescues it — the exact shape of a real
// http-only image CDN.

const ADMIN_EMAIL = "e2e-admin@example.com";
const ADMIN_PASSWORD = "correct-horse-battery";
const IMAGE_URL = "http://api:8000/logo.jpeg";

interface UserCast {
  email: string;
  password: string;
  accessToken: string;
}

async function ensureAdmin(request: APIRequestContext): Promise<string> {
  await request.post("/api/v1/auth/register", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  const login = await request.post("/api/v1/auth/login", {
    data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
  });
  expect(login.ok()).toBeTruthy();
  return ((await login.json()) as { access_token: string }).access_token;
}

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

  const email = `e2e-mirror-${Date.now()}-${Math.random()
    .toString(36)
    .slice(2, 8)}@example.com`;
  const password = "mirror-me-first";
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

async function loginViaUi(page: Page, user: {
  email: string;
  password: string;
}): Promise<void> {
  await page.goto("/login");
  await page.getByLabel("Email").fill(user.email);
  await page.getByLabel("Password").fill(user.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Collection" })).toBeVisible();
}

function uniqueBarcode(): string {
  return `4${Date.now()}${Math.random().toString(10).slice(2, 6)}`;
}

function marker(prefix: string): string {
  return `${prefix} ${Math.random().toString(36).slice(2, 7)}`;
}

test.describe("v0.10.2: external image mirroring", () => {
  test("an external box image swaps to a local mirror on view and persists", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request);
    const title = marker("Mirror Prober");
    const added = await request.post("/api/v1/collection/items", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: {
        puzzle: {
          brand: "Fixture Puzzles",
          title,
          piece_count: 1000,
          barcode: uniqueBarcode(),
          image_url: IMAGE_URL,
        },
        status: "unopened",
        missing_pieces: 0,
        tags: [],
      },
    });
    expect(added.ok()).toBeTruthy();

    await loginViaUi(page, user);

    // The card starts on the dead external URL; the lazy mirror swaps the
    // src to the same-origin media route once the bytes are rehosted.
    const cover = page.getByRole("img", { name: new RegExp(title, "i") }).first();
    await expect(cover).toHaveAttribute("src", /\/api\/v1\/media\/catalog\/[\w-]+/, {
      timeout: 10_000,
    });

    // The swap lives server-side: a reload keeps the local URL.
    await page.reload();
    await expect(cover).toHaveAttribute("src", /\/api\/v1\/media\/catalog\/[\w-]+/);

    // The rehosted bytes are served by the public media route.
    const src = (await cover.getAttribute("src")) as string;
    const media = await request.get(src);
    expect(media.ok()).toBeTruthy();
    expect(media.headers()["content-type"]).toContain("image/");
    // No cleanup: the item lives in this run's invited user's own personal
    // workspace, invisible to later specs (they count other workspaces).
  });
});
