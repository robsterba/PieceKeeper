"""Collection items: CRUD, search/filter/sort, catalog dedupe, scoping, lending.

The scoping tests here are part of the "user A cannot see workspace B, ever"
core the plan wants at 100% coverage.
"""

import uuid
from datetime import date

import pytest

from tests.conftest import (
    _email,
    add_item,
    bearer,
    create_invite,
    invited_user,
    log_completion,
    make_user,
    patch_item,
    personal_workspace,
)

PASSWORD = "puzzlelover123"


@pytest.fixture(scope="session")
async def solo(api, admin):
    """A user with a personal workspace and a few items."""
    return await invited_user(api, admin, "solo", PASSWORD)


def _puzzle(suffix: str, piece_count: int = 1000, **extra) -> dict:
    return {
        "brand": f"Brand {suffix}",
        "title": f"Title {suffix}",
        "piece_count": piece_count,
        **extra,
    }


async def test_add_item_with_new_puzzle_fields(api, solo):
    item = await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(uuid.uuid4().hex[:6], artist="Jane Doe", dimensions="70x50cm"),
        status="unopened",
        storage_location="Shelf A",
        notes="Birthday gift",
        tags=["flowers", "  flowers ", "Spring  Scene"],
    )
    assert item["status"] == "unopened"
    assert item["storage_location"] == "Shelf A"
    assert item["missing_pieces"] == 0
    assert item["puzzle"]["brand"].startswith("Brand ")
    assert item["puzzle"]["artist"] == "Jane Doe"
    # Tag names are normalized and deduplicated.
    assert item["tags"] == ["flowers", "Spring Scene"]
    assert item["completions_count"] == 0
    assert item["workspace_id"]


async def test_add_item_reuses_catalog_entry_by_barcode(api, solo):
    barcode = f"400{uuid.uuid4().hex[:10]}"
    first = await add_item(api, solo["tokens"], puzzle=_puzzle("bc1", barcode=barcode))
    second = await add_item(api, solo["tokens"], puzzle=_puzzle("bc2", barcode=barcode))
    assert first["puzzle"]["id"] == second["puzzle"]["id"]
    assert first["puzzle"]["title"] == "Title bc1"  # first entry wins


async def test_add_item_reuses_catalog_entry_by_identity(api, solo):
    suffix = uuid.uuid4().hex[:6]
    first = await add_item(api, solo["tokens"], puzzle=_puzzle(suffix))
    second = await add_item(
        api,
        solo["tokens"],
        puzzle={
            "brand": f"  Brand   {suffix} ",
            "title": f"Title {suffix}",
            "piece_count": 1000,
        },
    )
    assert first["puzzle"]["id"] == second["puzzle"]["id"]


async def test_add_item_with_existing_puzzle_id(api, solo):
    created = await add_item(api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        json={"puzzle_id": created["puzzle"]["id"]},
    )
    assert response.status_code == 201, response.text
    assert response.json()["puzzle"]["id"] == created["puzzle"]["id"]


async def test_add_item_rejects_both_and_neither_puzzle_sources(api, solo):
    puzzle = _puzzle(uuid.uuid4().hex[:6])
    both = await api.post(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        json={"puzzle": puzzle, "puzzle_id": "00000000-0000-0000-0000-000000000000"},
    )
    assert both.status_code == 422
    neither = await api.post("/api/v1/collection/items", headers=bearer(solo["tokens"]), json={})
    assert neither.status_code == 422


async def test_add_item_unknown_puzzle_id_404(api, solo):
    response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        json={"puzzle_id": "00000000-0000-0000-0000-000000000000"},
    )
    assert response.status_code == 404


async def test_add_item_to_foreign_workspace_404(api, admin, solo):
    other = await invited_user(api, admin, "foreign", PASSWORD)
    other_ws = await personal_workspace(api, other["tokens"])
    response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        json={"workspace_id": other_ws["id"], "puzzle": _puzzle(uuid.uuid4().hex[:6])},
    )
    assert response.status_code == 404


async def test_get_patch_delete_item(api, solo):
    item = await add_item(api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))

    got = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(solo["tokens"]))
    assert got.status_code == 200
    assert got.json()["id"] == item["id"]

    patched = await patch_item(
        api,
        solo["tokens"],
        item["id"],
        {"storage_location": "Bin 3", "missing_pieces": 2, "tags": ["lost piece"]},
    )
    assert patched.status_code == 200
    body = patched.json()
    assert body["storage_location"] == "Bin 3"
    assert body["missing_pieces"] == 2
    assert body["tags"] == ["lost piece"]
    assert body["status"] == "unopened"

    deleted = await api.delete(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(solo["tokens"])
    )
    assert deleted.status_code == 204
    assert (
        await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(solo["tokens"]))
    ).status_code == 404


async def test_search_filters_sort_and_pagination(api, solo):
    marker = uuid.uuid4().hex[:6]
    spring = await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(f"{marker}-spring", 500, artist="Ada Lovelace"),
        status="completed",
        tags=["flowers"],
    )
    winter = await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(f"{marker}-winter", 2000, artist="Grace Hopper"),
        status="in_progress",
        tags=["snow"],
    )
    tiny = await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(f"{marker}-tiny", 100),
        status="unopened",
        tags=["flowers"],
    )

    async def listing(**params):
        response = await api.get(
            "/api/v1/collection/items",
            headers=bearer(solo["tokens"]),
            params=params,
        )
        assert response.status_code == 200, response.text
        return response.json()

    # Text search hits brand, title, and artist.
    assert [i["id"] for i in (await listing(q=f"Title {marker}-winter"))["items"]] == [winter["id"]]
    assert [i["id"] for i in (await listing(q="Grace Hopper"))["items"]] == [winter["id"]]
    # Status, tag, and piece filters (scoped to this test's marker).
    assert [i["id"] for i in (await listing(q=marker, status="unopened"))["items"]] == [tiny["id"]]
    flowers = await listing(q=marker, tag="flowers")
    assert {i["id"] for i in flowers["items"]} == {spring["id"], tiny["id"]}
    # Piece range.
    mid = await listing(q=marker, min_pieces=500, max_pieces=2000)
    assert {i["id"] for i in mid["items"]} == {spring["id"], winter["id"]}
    # Sorting by piece count.
    assert [i["id"] for i in (await listing(q=marker, sort="pieces_asc"))["items"]] == [
        tiny["id"],
        spring["id"],
        winter["id"],
    ]
    # Pagination.
    page = await listing(q=marker, sort="pieces_desc", limit=2, offset=1)
    assert page["total"] == 3
    assert [i["id"] for i in page["items"]] == [spring["id"], tiny["id"]]


async def test_brand_filter(api, solo):
    marker = uuid.uuid4().hex[:6]
    item = await add_item(api, solo["tokens"], puzzle=_puzzle(marker))
    response = await api.get(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        params={"brand": f"Brand {marker}"},
    )
    assert response.status_code == 200
    assert [i["id"] for i in response.json()["items"]] == [item["id"]]


async def test_lent_out_lifecycle(api, solo):
    item = await add_item(api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))

    # Requires a borrower name.
    denied = await patch_item(api, solo["tokens"], item["id"], {"status": "lent_out"})
    assert denied.status_code == 422
    assert "BORROWER_REQUIRED" in denied.json()["detail"]

    lent = await patch_item(
        api, solo["tokens"], item["id"], {"status": "lent_out", "borrower": "Sam"}
    )
    assert lent.status_code == 200
    body = lent.json()
    assert body["status"] == "lent_out"
    assert body["borrower"] == "Sam"
    assert body["lent_out_at"] == date.today().isoformat()  # defaults to today

    # Borrower can be corrected while lent out.
    corrected = await patch_item(api, solo["tokens"], item["id"], {"borrower": "Alex"})
    assert corrected.json()["borrower"] == "Alex"
    assert corrected.json()["status"] == "lent_out"

    # Leaving lent_out clears the lending fields.
    back = await patch_item(api, solo["tokens"], item["id"], {"status": "completed"})
    assert back.json()["borrower"] is None
    assert back.json()["lent_out_at"] is None


async def test_create_lent_out_item_requires_borrower(api, solo):
    response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        json={"puzzle": _puzzle(uuid.uuid4().hex[:6]), "status": "lent_out"},
    )
    assert response.status_code == 422
    created = await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(uuid.uuid4().hex[:6]),
        status="lent_out",
        borrower="Sam",
    )
    assert created["status"] == "lent_out"
    assert created["borrower"] == "Sam"


async def test_wishlist_status(api, solo):
    item = await add_item(
        api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]), status="wishlist"
    )
    assert item["status"] == "wishlist"


async def test_invalid_status_rejected(api, solo):
    response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(solo["tokens"]),
        json={"puzzle": _puzzle(uuid.uuid4().hex[:6]), "status": "lost"},
    )
    assert response.status_code == 422


async def test_tags_listing(api, solo):
    marker = f"tag-{uuid.uuid4().hex[:6]}"
    await add_item(api, solo["tokens"], puzzle=_puzzle(marker), tags=[marker])
    response = await api.get("/api/v1/collection/tags", headers=bearer(solo["tokens"]))
    assert response.status_code == 200
    assert marker in [t["name"] for t in response.json()]


async def test_workspace_scoping_isolation(api, admin, solo):
    """Another user never sees, edits, or deletes solo's items."""
    other = await invited_user(api, admin, "isohelper", PASSWORD)
    item = await add_item(api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))

    response = await api.get("/api/v1/collection/items", headers=bearer(other["tokens"]))
    assert response.status_code == 200
    assert item["id"] not in [i["id"] for i in response.json()["items"]]

    got = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(other["tokens"]))
    assert got.status_code == 404
    got = await patch_item(api, other["tokens"], item["id"], {"status": "completed"})
    assert got.status_code == 404
    got = await api.delete(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(other["tokens"])
    )
    assert got.status_code == 404

    # And it stays solo's item afterwards.
    mine = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(solo["tokens"]))
    assert mine.status_code == 200
    assert mine.json()["status"] == "unopened"


async def test_shared_workspace_members_see_items(api, admin):
    """A member of a workspace sees items created in it (family use case)."""
    owner = await invited_user(api, admin, "familyowner", PASSWORD)
    owner_ws = await personal_workspace(api, owner["tokens"])
    invite = await create_invite(api, owner["tokens"], owner_ws["id"])
    member = await make_user(api, _email("familymember"), PASSWORD, invite["token"])

    item = await add_item(
        api, owner["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]), workspace_id=owner_ws["id"]
    )
    listing = await api.get("/api/v1/collection/items", headers=bearer(member["tokens"]))
    assert item["id"] in [i["id"] for i in listing.json()["items"]]
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(member["tokens"])
    )
    assert detail.status_code == 200


async def test_catalog_search_and_get(api, solo):
    barcode = f"401{uuid.uuid4().hex[:10]}"
    item = await add_item(
        api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6], barcode=barcode)
    )

    found = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(solo["tokens"]),
        params={"barcode": barcode},
    )
    assert found.status_code == 200
    assert [p["id"] for p in found.json()["items"]] == [item["puzzle"]["id"]]
    assert found.json()["total"] == 1

    by_query = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(solo["tokens"]),
        params={"q": item["puzzle"]["title"]},
    )
    assert by_query.status_code == 200
    assert item["puzzle"]["id"] in [p["id"] for p in by_query.json()["items"]]

    # v0.2.0: an empty query browses the most recent catalog entries.
    browse = await api.get("/api/v1/catalog/puzzles", headers=bearer(solo["tokens"]))
    assert browse.status_code == 200
    assert item["puzzle"]["id"] in [p["id"] for p in browse.json()["items"]]

    detail = await api.get(
        f"/api/v1/catalog/puzzles/{item['puzzle']['id']}",
        headers=bearer(solo["tokens"]),
    )
    assert detail.status_code == 200
    assert detail.json()["id"] == item["puzzle"]["id"]

    missing = await api.get(
        "/api/v1/catalog/puzzles/00000000-0000-0000-0000-000000000000",
        headers=bearer(solo["tokens"]),
    )
    assert missing.status_code == 404


async def test_tags_reuse_case_insensitively(api, solo):
    """v0.17: "Flowers" reuses the existing "flowers" tag — the tag vocabulary
    cannot fork case-variants."""
    marker = uuid.uuid4().hex[:6]
    first = await add_item(
        api, solo["tokens"], puzzle=_puzzle(f"{marker}a"), tags=[f"Season {marker}".title()]
    )
    assert first["tags"] == [f"Season {marker}".title()]

    lower = f"season {marker}"
    second = await add_item(
        api, solo["tokens"], puzzle=_puzzle(f"{marker}b"), tags=[lower, lower.upper()]
    )
    # The existing tag is reused and keeps its original casing.
    assert second["tags"] == [f"Season {marker}".title()]

    tags = await api.get("/api/v1/collection/tags", headers=bearer(solo["tokens"]))
    names = [t["name"] for t in tags.json()]
    assert len([n for n in names if n.lower() == lower]) == 1


async def test_suggestions_list_previously_used_values(api, admin, solo):
    """v0.17 autocomplete source: tags, storage locations, and lender names
    the user has used, most-used locations first."""
    marker = uuid.uuid4().hex[:6]
    shelf = f"Shelf {marker}"
    bin_ = f"Bin {marker}"
    lender = f"Sam {marker}"
    await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(f"{marker}a"),
        storage_location=shelf,
        tags=[f"tag{marker}"],
    )
    await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(f"{marker}b"),
        storage_location=shelf,
        tags=[f"tag{marker}"],
    )
    await add_item(
        api,
        solo["tokens"],
        puzzle=_puzzle(f"{marker}c"),
        storage_location=bin_,
        status="lent_out",
        borrower=lender,
    )

    response = await api.get("/api/v1/collection/suggestions", headers=bearer(solo["tokens"]))
    assert response.status_code == 200
    body = response.json()
    assert f"tag{marker}" in body["tags"]
    assert shelf in body["locations"]
    assert bin_ in body["locations"]
    assert lender in body["borrowers"]
    # The twice-used shelf outranks the once-used bin.
    assert body["locations"].index(shelf) < body["locations"].index(bin_)

    # Scoped: another account never sees the vocabulary.
    stranger = await invited_user(api, admin, f"suggestion{marker[:6]}", PASSWORD)
    theirs = await api.get("/api/v1/collection/suggestions", headers=bearer(stranger["tokens"]))
    assert theirs.json() == {"tags": [], "locations": [], "borrowers": []}


async def test_traded_away_clears_the_storage_location(api, solo):
    """v0.22: a traded-away puzzle is not on the shelf — the location must go
    with it, or the shelf list lies. Lending keeps the location: the puzzle
    comes back to the same spot."""
    tokens = solo["tokens"]
    added = await add_item(api, tokens, puzzle=_puzzle(uuid.uuid4().hex[:6]))
    shelved = await patch_item(api, tokens, added["id"], {"storage_location": "Shelf A"})
    assert shelved.json()["storage_location"] == "Shelf A"

    lent = await patch_item(api, tokens, added["id"], {"status": "lent_out", "borrower": "Sam"})
    assert lent.json()["storage_location"] == "Shelf A"  # a loan keeps the spot

    traded = await patch_item(api, tokens, added["id"], {"status": "traded_away"})
    assert traded.status_code == 200
    assert traded.json()["storage_location"] is None

    # Even an explicit location cannot stick to a puzzle that left the shelf.
    stubborn = await patch_item(api, tokens, added["id"], {"storage_location": "Loft"})
    assert stubborn.status_code == 200
    assert stubborn.json()["storage_location"] is None


async def test_completion_record_survives_trade_away(api, solo):
    """v0.24: completed_at is the permanent record — stamped by the first
    completion, kept through a trade-away (and any other status move),
    while the storage location still clears."""
    tokens = solo["tokens"]
    added = await add_item(api, tokens, puzzle=_puzzle(uuid.uuid4().hex[:6]))
    item_id = added["id"]

    await log_completion(api, tokens, item_id, finished_at="2025-06-15")
    solved = await api.get(f"/api/v1/collection/items/{item_id}", headers=bearer(tokens))
    assert solved.json()["status"] == "completed"
    assert solved.json()["completed_at"] == "2025-06-15"

    # A second, earlier completion moves the earliest-known date back.
    await log_completion(api, tokens, item_id, finished_at="2025-03-01")
    earlier = await api.get(f"/api/v1/collection/items/{item_id}", headers=bearer(tokens))
    assert earlier.json()["completed_at"] == "2025-03-01"

    traded = await patch_item(api, tokens, item_id, {"status": "traded_away"})
    assert traded.json()["status"] == "traded_away"
    assert traded.json()["storage_location"] is None
    assert traded.json()["completed_at"] == "2025-03-01"

    # The record survives a later manual flip away, too — status answers
    # "where is it now", completed_at answers "did we ever finish it".
    pulled_back = await patch_item(api, tokens, item_id, {"status": "in_progress"})
    assert pulled_back.json()["completed_at"] == "2025-03-01"


async def test_manual_and_direct_completion_paths_stamp_the_record(api, solo):
    tokens = solo["tokens"]
    added = await add_item(api, tokens, puzzle=_puzzle(uuid.uuid4().hex[:6]), status="completed")
    assert added["completed_at"] == date.today().isoformat()

    fresh = await add_item(api, tokens, puzzle=_puzzle(uuid.uuid4().hex[:6]))
    flipped = await patch_item(api, tokens, fresh["id"], {"status": "completed"})
    assert flipped.json()["completed_at"] == date.today().isoformat()

    # A puzzle that never reached completed carries no record.
    assert fresh["completed_at"] is None


async def test_traded_away_leaves_the_default_list_but_stays_reachable(api, solo):
    """v0.24: the default list reads as the shelf ("what I have");
    traded-away history comes back on request or by explicit status filter."""
    tokens = solo["tokens"]
    kept = await add_item(api, tokens, puzzle=_puzzle(uuid.uuid4().hex[:6]))
    gone = await add_item(api, tokens, puzzle=_puzzle(uuid.uuid4().hex[:6]))
    await patch_item(api, tokens, gone["id"], {"status": "traded_away"})

    default_list = await api.get("/api/v1/collection/items", headers=bearer(tokens))
    default_ids = [item["id"] for item in default_list.json()["items"]]
    assert kept["id"] in default_ids
    assert gone["id"] not in default_ids

    with_history = await api.get(
        "/api/v1/collection/items",
        headers=bearer(tokens),
        params={"include_traded": "true"},
    )
    history_ids = [item["id"] for item in with_history.json()["items"]]
    assert kept["id"] in history_ids
    assert gone["id"] in history_ids

    by_filter = await api.get(
        "/api/v1/collection/items",
        headers=bearer(tokens),
        params={"status": "traded_away"},
    )
    filtered_ids = [item["id"] for item in by_filter.json()["items"]]
    assert gone["id"] in filtered_ids
    assert kept["id"] not in filtered_ids


async def test_duplicate_guard_matches_brand_and_title_any_case(api, solo):
    """v0.22: the add form asks before creating a second copy. The match
    tolerates case and stray whitespace — the same courtesy as the tag
    suggestions — and never guesses on a partial name."""
    marker = uuid.uuid4().hex[:6]
    added = await add_item(api, solo["tokens"], puzzle=_puzzle(marker), status="wishlist")

    found = await api.get(
        "/api/v1/collection/duplicates",
        params={"brand": f" brand {marker} ", "title": f"TITLE {marker}"},
        headers=bearer(solo["tokens"]),
    )
    assert found.status_code == 200
    body = found.json()
    assert [item["id"] for item in body["items"]] == [added["id"]]
    assert body["items"][0]["status"] == "wishlist"
    assert body["items"][0]["brand"] == f"Brand {marker}"

    # A different puzzle is not a duplicate.
    other = await api.get(
        "/api/v1/collection/duplicates",
        params={"brand": f"Brand {marker}", "title": "Some Other Title"},
        headers=bearer(solo["tokens"]),
    )
    assert other.json() == {"items": []}

    # Nothing usable to match on means no matches, never an error.
    empty = await api.get("/api/v1/collection/duplicates", headers=bearer(solo["tokens"]))
    assert empty.status_code == 200
    assert empty.json() == {"items": []}


async def test_duplicate_guard_matches_barcode(api, solo):
    barcode = f"400{uuid.uuid4().hex[:10]}"
    await add_item(api, solo["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6], barcode=barcode))

    found = await api.get(
        "/api/v1/collection/duplicates",
        params={"barcode": barcode},
        headers=bearer(solo["tokens"]),
    )
    assert found.status_code == 200
    assert len(found.json()["items"]) == 1


async def test_duplicate_guard_stays_within_the_users_shelves(api, admin, solo):
    """Another household's identical puzzle is not this user's duplicate."""
    marker = uuid.uuid4().hex[:6]
    stranger = await invited_user(api, admin, f"guard{marker[:6]}", PASSWORD)
    await add_item(api, stranger["tokens"], puzzle=_puzzle(marker))

    mine = await api.get(
        "/api/v1/collection/duplicates",
        params={"brand": f"Brand {marker}", "title": f"Title {marker}"},
        headers=bearer(solo["tokens"]),
    )
    assert mine.json() == {"items": []}

    theirs = await api.get(
        "/api/v1/collection/duplicates",
        params={"brand": f"Brand {marker}", "title": f"Title {marker}"},
        headers=bearer(stranger["tokens"]),
    )
    assert len(theirs.json()["items"]) == 1
