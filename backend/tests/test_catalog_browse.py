"""Community catalog browse (v1.1): the shared catalog as its own surface.

Every member can browse and search the whole catalog — the same rows the
scan pipeline reads — and per-entry stats answer the community questions:
how many collections hold this puzzle, how many members finished it.
Counts only; identities and times stay private.
"""

import uuid

from .conftest import add_item, bearer, invited_user, log_completion

PASSWORD = "correct-horse-battery"


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


def _puzzle() -> dict:
    return {"brand": "Stats Brand", "title": f"Stats {_suffix()}", "piece_count": 500}


async def test_stats_count_collections_completions_and_solvers(api, admin):
    """Two members in different workspaces hold the same entry; one logs
    two completions, the other one. The counts roll up app-wide, and the
    solver count dedupes the repeat finisher."""
    owner = await invited_user(api, admin, "browse1", PASSWORD)
    other = await invited_user(api, admin, "browse2", PASSWORD)
    item = await add_item(api, owner["tokens"], puzzle=_puzzle())
    puzzle_id = item["puzzle"]["id"]

    # The second member references the same catalog entry (scan-style).
    second = await api.post(
        "/api/v1/collection/items",
        headers=bearer(other["tokens"]),
        json={"puzzle_id": puzzle_id},
    )
    assert second.status_code == 201, second.text

    await log_completion(api, owner["tokens"], item["id"])
    await log_completion(api, owner["tokens"], item["id"], finished_at="2025-12-02")
    await log_completion(api, other["tokens"], second.json()["id"])

    # A regular member reads the app-wide counts — that is the point.
    response = await api.get(
        f"/api/v1/catalog/puzzles/{puzzle_id}/stats", headers=bearer(owner["tokens"])
    )
    assert response.status_code == 200, response.text
    stats = response.json()
    assert stats["collections"] == 2
    assert stats["items"] == 2
    assert stats["completions"] == 3
    assert stats["solvers"] == 2


async def test_stats_for_an_entry_only_the_contributor_holds(api, admin):
    user = await invited_user(api, admin, "browse3", PASSWORD)
    item = await add_item(api, user["tokens"], puzzle=_puzzle())

    response = await api.get(
        f"/api/v1/catalog/puzzles/{item['puzzle']['id']}/stats",
        headers=bearer(user["tokens"]),
    )
    assert response.status_code == 200, response.text
    stats = response.json()
    assert stats["collections"] == 1
    assert stats["items"] == 1
    assert stats["completions"] == 0
    assert stats["solvers"] == 0


async def test_stats_requires_authentication(api):
    response = await api.get(f"/api/v1/catalog/puzzles/{uuid.uuid4()}/stats")
    assert response.status_code == 401


async def test_stats_unknown_puzzle(api, admin):
    response = await api.get(
        f"/api/v1/catalog/puzzles/{uuid.uuid4()}/stats", headers=bearer(admin["tokens"])
    )
    assert response.status_code == 404


async def test_source_filter_separates_provenance(api, admin):
    """v1.1 catalog browse: the source filter splits user-contributed
    entries from provider-enriched ones — the catalog's growth story."""
    user = await invited_user(api, admin, "browse4", PASSWORD)
    puzzle = _puzzle()
    item = await add_item(api, user["tokens"], puzzle=puzzle)

    mine = await api.get(
        "/api/v1/catalog/puzzles",
        params={"q": puzzle["title"], "source": "user"},
        headers=bearer(user["tokens"]),
    )
    assert mine.status_code == 200, mine.text
    body = mine.json()
    assert body["total"] == 1
    assert [p["id"] for p in body["items"]] == [item["puzzle"]["id"]]

    providers = await api.get(
        "/api/v1/catalog/puzzles",
        params={"q": puzzle["title"], "source": "provider"},
        headers=bearer(user["tokens"]),
    )
    assert providers.status_code == 200, providers.text
    assert providers.json()["total"] == 0
