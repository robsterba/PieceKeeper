import { expect, test, type APIRequestContext } from "@playwright/test";
import {
  ADMIN_EMAIL,
  ADMIN_PASSWORD,
  inviteUser,
  loginViaUi,
  marker,
  uniqueBarcode,
} from "./helpers";

// v1.1 Phase A: the community catalog browse page. Members search the
// shared catalog, narrow it by verification and provenance, and read an
// entry's facts plus its app-wide usage stats. Superusers additionally get
// the moderation surface — the collections usage list, one-tap verify, and
// the admin shortcut — which regular members never see. Data is arranged
// through the API the way other specs do: adding an item with a fresh
// barcode contributes an unverified user-source catalog entry.

interface ContributedEntry {
  itemId: string;
  puzzleId: string;
}

/** Contribute a catalog entry the way a member does: an item with a fresh
 * barcode creates an unverified user-source entry in their workspace. */
async function contributeEntry(
  request: APIRequestContext,
  accessToken: string,
  title: string,
  barcode: string,
): Promise<ContributedEntry> {
  const added = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: {
      puzzle: { brand: "Ravensburger", title, piece_count: 1000, barcode },
      status: "unopened",
      missing_pieces: 0,
      tags: [],
    },
  });
  expect(added.ok()).toBeTruthy();
  const body = (await added.json()) as { id: string; puzzle: { id: string } };
  return { itemId: body.id, puzzleId: body.puzzle.id };
}

test.describe("v1.1: community catalog browse", () => {
  test("a member's contributed entry is findable via search and the filters narrow", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "catalog-browse");
    const title = marker("Blue Heron");
    await contributeEntry(request, user.accessToken, title, uniqueBarcode());

    await loginViaUi(page, user);
    // The nav addition (v1.1): Catalog sits in the header for every member.
    await page.getByRole("link", { name: "Catalog" }).click();
    await expect(page.getByRole("heading", { name: "Catalog" })).toBeVisible();

    // Search finds the fresh contribution.
    await page.getByLabel("Search catalog").fill(title);
    const card = page.locator("li").filter({ hasText: title });
    await expect(card).toBeVisible();
    await expect(card.getByTestId("verified-badge")).toHaveText("Unverified");
    await expect(card.getByRole("link", { name: title })).toHaveAttribute(
      "href",
      new RegExp(`/catalog/.+`),
    );

    // The verified filter narrows the unverified entry out…
    await page.getByRole("button", { name: "Verified", exact: true }).click();
    await expect(card).toHaveCount(0);

    // …the unverified filter brings it back…
    await page.getByRole("button", { name: "Unverified", exact: true }).click();
    await expect(card).toBeVisible();

    // …and so does provenance: the entry is a member contribution.
    await page.getByLabel("Source").selectOption("user");
    await expect(card).toBeVisible();
    await page.getByLabel("Source").selectOption("myspeedpuzzling");
    await expect(card).toHaveCount(0);
  });

  test("the detail page shows an entry's facts and stats line, with no admin tools for members", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "catalog-browse");
    const title = marker("Cliff Walk");
    const { itemId, puzzleId } = await contributeEntry(
      request,
      user.accessToken,
      title,
      uniqueBarcode(),
    );

    // One logged completion: the stats line has real usage to report.
    const done = await request.post("/api/v1/completions", {
      headers: { Authorization: `Bearer ${user.accessToken}` },
      data: { item_id: itemId, finished_at: "2026-11-30" },
    });
    expect(done.ok()).toBeTruthy();

    await loginViaUi(page, user);
    await page.goto(`/catalog/${puzzleId}`);

    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await expect(page.getByText("Ravensburger")).toBeVisible();
    await expect(page.getByText("1,000")).toBeVisible();
    await expect(page.getByTestId("verified-badge")).toHaveText("Unverified");
    await expect(page.getByTestId("stats-line")).toHaveText(
      "Held by 1 collection · 1 completion by 1 member",
    );

    // The shared catalog's public face: no moderation tools, no workspace names.
    await expect(page.getByRole("button", { name: "Verify" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Edit in admin" })).toHaveCount(0);
    await expect(page.getByTestId("entry-collections")).toHaveCount(0);
  });

  test("a superuser verifies an unverified entry in place from the detail page", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "catalog-browse");
    const title = marker("Teahouse");
    const { puzzleId } = await contributeEntry(
      request,
      user.accessToken,
      title,
      uniqueBarcode(),
    );

    await loginViaUi(page, { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    await page.goto(`/catalog/${puzzleId}`);

    // The superuser surface: the usage list (the contributor's collection
    // holds the entry) and the admin shortcut.
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    const usage = page.getByTestId("entry-collections");
    await expect(usage.getByText(/1 item/)).toBeVisible();
    await expect(page.getByRole("link", { name: "Edit in admin" })).toHaveAttribute(
      "href",
      "/admin?tab=catalog",
    );

    // One tap: the badge flips without leaving the page.
    await expect(page.getByTestId("verified-badge")).toHaveText("Unverified");
    await page.getByRole("button", { name: "Verify" }).click();
    await expect(page.getByTestId("verified-badge")).toHaveText("Verified");
    await expect(page.getByRole("button", { name: "Verify" })).toHaveCount(0);
  });
});
