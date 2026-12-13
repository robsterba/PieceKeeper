"""Catalog management (v0.2.0): trusted editing of catalog entries.

Phase 4 made verified entries immutable for everyone; management adds a
trusted editor — the superuser — who can fix any entry (verified included,
verification preserved). Edits land on the shared catalog, so every
collection item referencing the puzzle picks up the corrected data, and
historical rates re-compute from the live piece count.
"""

import uuid

from .conftest import add_item, bearer, invited_user, log_completion

PASSWORD = "correct-horse-battery"


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


async def _entry(api, owner: dict, **puzzle_fields) -> dict:
    """Owner contributes a catalog entry; returns the catalog puzzle."""
    puzzle = {
        "brand": "Pomegranate Artesa",
        "title": f"Sierra Spring {_suffix()}",
        "piece_count": 1000,
        "barcode": f"7{_suffix()}",
    }
    puzzle.update(puzzle_fields)
    item = await add_item(api, owner["tokens"], puzzle=puzzle)
    return item["puzzle"]


async def test_superuser_edits_verified_entry_and_keeps_verified(api, admin):
    owner = await invited_user(api, admin, "mgmt1", PASSWORD)
    puzzle = await _entry(api, owner)

    confirm = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(admin["tokens"])
    )
    assert confirm.status_code == 200

    response = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(admin["tokens"]),
        json={"piece_count": 500, "brand": "Pomegranate", "artist": "Kim Wiggins"},
    )
    assert response.status_code == 200, response.text
    corrected = response.json()
    assert corrected["piece_count"] == 500
    assert corrected["brand"] == "Pomegranate"
    assert corrected["artist"] == "Kim Wiggins"
    # A trusted fix, not a re-verification: the entry stays verified and
    # the original scan confirmation's provenance is untouched.
    assert corrected["verified"] is True
    assert corrected["verified_by_user_id"] == admin["user"]["id"]


async def test_verified_entry_edit_propagates_to_collection_items(api, admin):
    owner = await invited_user(api, admin, "mgmt2", PASSWORD)
    puzzle = await _entry(api, owner, piece_count=1000)
    items = await api.get(
        "/api/v1/collection/items",
        headers=bearer(owner["tokens"]),
        params={"q": puzzle["title"]},
    )
    item_id = items.json()["items"][0]["id"]

    await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(admin["tokens"])
    )
    edit = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(admin["tokens"]),
        json={"piece_count": 500},
    )
    assert edit.status_code == 200

    # The catalog is shared: the owner's item immediately shows the fix.
    detail = await api.get(f"/api/v1/collection/items/{item_id}", headers=bearer(owner["tokens"]))
    assert detail.json()["puzzle"]["piece_count"] == 500


async def test_piece_count_edit_re_rates_historical_completions(api, admin):
    owner = await invited_user(api, admin, "mgmt3", PASSWORD)
    puzzle = await _entry(api, owner, piece_count=1000)
    items = await api.get(
        "/api/v1/collection/items",
        headers=bearer(owner["tokens"]),
        params={"q": puzzle["title"]},
    )
    item_id = items.json()["items"][0]["id"]
    await log_completion(api, owner["tokens"], item_id, active_seconds=6000)

    # 1000 pieces / 100 min = 10.0 pieces/min before the fix.
    before = await api.get(
        "/api/v1/completions", headers=bearer(owner["tokens"]), params={"item_id": item_id}
    )
    assert before.json()[0]["pieces_per_minute"] == 10.0

    await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(admin["tokens"])
    )
    edit = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(admin["tokens"]),
        json={"piece_count": 500},
    )
    assert edit.status_code == 200

    # Rates are computed from the live piece count: the box said 500, so the
    # history honestly re-rates to 5.0 — a typo fix, not a rewrite.
    after = await api.get(
        "/api/v1/completions", headers=bearer(owner["tokens"]), params={"item_id": item_id}
    )
    assert after.json()[0]["pieces_per_minute"] == 5.0


async def test_superuser_edit_of_strangers_unverified_entry_verifies(api, admin):
    # The confirm-on-correct rule is role-independent: a superuser who is
    # not the contributor verifies the entry by correcting it, like anyone
    # else with the box in hand.
    owner = await invited_user(api, admin, "mgmt4", PASSWORD)
    puzzle = await _entry(api, owner, piece_count=999)

    response = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(admin["tokens"]),
        json={"piece_count": 1000},
    )
    assert response.status_code == 200, response.text
    corrected = response.json()
    assert corrected["piece_count"] == 1000
    assert corrected["verified"] is True
    assert corrected["verified_by_user_id"] == admin["user"]["id"]


async def test_browse_lists_recent_entries_first(api, admin):
    owner = await invited_user(api, admin, "mgmt5", PASSWORD)
    first = await _entry(api, owner)
    second = await _entry(api, owner)
    third = await _entry(api, owner)

    browse = await api.get("/api/v1/catalog/puzzles", headers=bearer(owner["tokens"]))
    assert browse.status_code == 200
    ids = [p["id"] for p in browse.json()["items"]]
    assert ids[:3] == [third["id"], second["id"], first["id"]]
    assert browse.json()["total"] >= 3

    capped = await api.get(
        "/api/v1/catalog/puzzles", headers=bearer(owner["tokens"]), params={"limit": 2}
    )
    assert [p["id"] for p in capped.json()["items"]][:2] == [third["id"], second["id"]]

    # v0.11.0: offset pages past the first rows; the total ignores paging.
    # Earlier tests in this file also contribute entries, so the assertions
    # stay relative to the browse listing rather than to fresh-only rows.
    browse_ids = [p["id"] for p in browse.json()["items"]]
    paged = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(owner["tokens"]),
        params={"limit": 2, "offset": 2},
    )
    assert [p["id"] for p in paged.json()["items"]] == browse_ids[2:4]
    assert paged.json()["total"] == capped.json()["total"]

    # A search still filters and stays title-ordered.
    search = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(owner["tokens"]),
        params={"q": first["title"]},
    )
    assert search.status_code == 200
    assert first["id"] in [p["id"] for p in search.json()["items"]]


async def test_verified_filter_lists_only_unverified(api, admin):
    """v0.11.0: the admin triage view defaults to the unverified queue."""
    owner = await invited_user(api, admin, "mgmt6", PASSWORD)
    pending = await _entry(api, owner)
    settled = await _entry(api, owner)

    confirmed = await api.post(
        f"/api/v1/catalog/puzzles/{settled['id']}/confirm",
        headers=bearer(admin["tokens"]),
    )
    assert confirmed.status_code == 200

    queue = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(admin["tokens"]),
        params={"verified": "false"},
    )
    assert queue.status_code == 200
    ids = [p["id"] for p in queue.json()["items"]]
    assert pending["id"] in ids
    assert settled["id"] not in ids
    assert queue.json()["total"] >= len(ids)  # total counts beyond the page

    done = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(admin["tokens"]),
        params={"verified": "true"},
    )
    done_ids = [p["id"] for p in done.json()["items"]]
    assert settled["id"] in done_ids
    assert pending["id"] not in done_ids

    both = await api.get("/api/v1/catalog/puzzles", headers=bearer(admin["tokens"]))
    assert both.json()["total"] >= queue.json()["total"] + done.json()["total"]


async def test_puzzle_collections_lists_workspaces_superuser_only(api, admin):
    """v0.11.0: which collections reference an entry — superuser-only."""
    owner = await invited_user(api, admin, "mgmt7", PASSWORD)
    entry = await _entry(api, owner)

    # A regular owner cannot see other users' workspace data.
    forbidden = await api.get(
        f"/api/v1/catalog/puzzles/{entry['id']}/collections",
        headers=bearer(owner["tokens"]),
    )
    assert forbidden.status_code == 403

    collections = await api.get(
        f"/api/v1/catalog/puzzles/{entry['id']}/collections",
        headers=bearer(admin["tokens"]),
    )
    assert collections.status_code == 200
    rows = collections.json()
    assert len(rows) == 1
    assert rows[0]["item_count"] == 1
    assert rows[0]["is_personal"] is True

    missing = await api.get(
        f"/api/v1/catalog/puzzles/{uuid.uuid4()}/collections",
        headers=bearer(admin["tokens"]),
    )
    assert missing.status_code == 404
