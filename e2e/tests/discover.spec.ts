import { expect, test, type APIRequestContext } from "@playwright/test";
import { inviteUser, loginViaUi } from "./helpers";

// Phase 5 acceptance (plan §12): the recommendation endpoint returns sensible
// suggestions from seeded history. Seeded via API (the arrange-then-look
// pattern shared with phases 2-4): a fresh puzzler with a clear brand
// history, one wishlist candidate that matches it, and one off-profile
// unopened candidate. The Discover page must rank the matching wishlist puzzle
// first with an honest reason; the narrative card stays absent while no LLM
// is configured (narratives are an optional decoration, not the product).

/** Add a collection item directly through the API. */
async function addItem(
  request: APIRequestContext,
  accessToken: string,
  puzzle: { brand: string; title: string; piece_count: number },
  status: string,
): Promise<{ id: string }> {
  const response = await request.post("/api/v1/collection/items", {
    headers: { Authorization: `Bearer ${accessToken}` },
    data: { puzzle, status },
  });
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as { id: string };
}

test.describe("Phase 5: recommendations", () => {
  test("the Discover page ranks the matching wishlist puzzle first with a reason", async ({
    page,
    request,
  }) => {
    const user = await inviteUser(request, "discover");
    const marker = `${Date.now()}${Math.random().toString(10).slice(2, 5)}`;

    // History: three finished Pomegranate Artesa 1000-piece puzzles.
    const finishedDays = ["2026-11-20", "2026-11-25", "2026-11-30"];
    for (const [index, day] of finishedDays.entries()) {
      const item = await addItem(
        request,
        user.accessToken,
        {
          brand: "Pomegranate Artesa",
          title: `Artesa Done ${index} ${marker}`,
          piece_count: 1000,
        },
        "in_progress",
      );
      const logged = await request.post("/api/v1/completions", {
        headers: { Authorization: `Bearer ${user.accessToken}` },
        data: {
          item_id: item.id,
          finished_at: day,
          active_seconds: 5400,
          mode: "casual",
        },
      });
      expect(logged.ok()).toBeTruthy();
    }

    // Candidates: a wishlist puzzle matching the history, and an off-profile
    // unopened one (3000 pieces, unknown brand → no signals, score 0).
    await addItem(
      request,
      user.accessToken,
      {
        brand: "Pomegranate Artesa",
        title: `Artesa Wish ${marker}`,
        piece_count: 1000,
      },
      "wishlist",
    );
    await addItem(
      request,
      user.accessToken,
      { brand: "Gibsons", title: `Harbour Lights ${marker}`, piece_count: 3000 },
      "unopened",
    );

    await loginViaUi(page, user);
    await page.goto("/discover");
    await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();

    // The brand-matched wishlist puzzle leads the list.
    const suggestions = page.locator(".recommendation-list li");
    await expect(suggestions).not.toHaveCount(0);
    await expect(suggestions.first()).toContainText(`Artesa Wish ${marker}`);
    await expect(suggestions.first()).toContainText(/you've finished 3 Pomegranate Artesa/i);

    // The §14 sponsored hook renders nothing while every slot is heuristic.
    await expect(page.getByText("Sponsored")).toHaveCount(0);

    // No LLM configured → no narrative card (narratives are optional).
    await expect(page.locator(".narrative-card")).toHaveCount(0);

    // The suggestion links into the collection item.
    await page.getByRole("link", { name: `Artesa Wish ${marker}` }).click();
    await expect(page).toHaveURL(new RegExp(`/items/[^/]+$`));
    await expect(
      page.getByRole("heading", { name: `Artesa Wish ${marker}` }),
    ).toBeVisible();
  });
});
