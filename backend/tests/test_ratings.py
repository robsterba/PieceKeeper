"""Personal puzzle ratings (v0.16): per-member 1-5 enjoyment ratings.

Covers the rating upsert endpoint, the ``your_rating`` field on item
responses, household privacy (ratings are as personal as times), capture at
completion time, CSV round-trips, and the stats average.
"""

import csv
import io
import uuid

import pytest

from tests.conftest import (
    _email,
    add_item,
    bearer,
    create_invite,
    invited_user,
    log_completion,
    make_user,
    personal_workspace,
)

PASSWORD = "correct-horse-battery"


def _puzzle(suffix: str) -> dict:
    return {"brand": f"Brand {suffix}", "title": f"Title {suffix}", "piece_count": 1000}


@pytest.fixture(scope="session")
async def rater(api, admin):
    return await invited_user(api, admin, "rater", PASSWORD)


async def _set_rating(api, tokens, item_id: str, rating: int | None):
    return await api.put(
        f"/api/v1/collection/items/{item_id}/rating",
        headers=bearer(tokens),
        json={"rating": rating},
    )


async def test_set_update_and_clear_rating(api, rater):
    item = await add_item(api, rater["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))

    # A fresh item has no rating.
    fresh = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"]))
    assert fresh.json()["your_rating"] is None

    set_four = await _set_rating(api, rater["tokens"], item["id"], 4)
    assert set_four.status_code == 200
    assert set_four.json() == {"rating": 4}

    # The rating rides on detail, list, and update responses alike.
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"])
    )
    assert detail.json()["your_rating"] == 4
    listed = await api.get("/api/v1/collection/items", headers=bearer(rater["tokens"]))
    mine = next(i for i in listed.json()["items"] if i["id"] == item["id"])
    assert mine["your_rating"] == 4

    # Latest opinion wins: a re-rate replaces, then a null clears.
    assert (await _set_rating(api, rater["tokens"], item["id"], 2)).json() == {"rating": 2}
    assert (await _set_rating(api, rater["tokens"], item["id"], None)).json() == {"rating": None}
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"])
    )
    assert detail.json()["your_rating"] is None


async def test_rating_range_validated(api, rater):
    item = await add_item(api, rater["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    for bad in (0, 6, -1):
        response = await _set_rating(api, rater["tokens"], item["id"], bad)
        assert response.status_code == 422, response.text
    # The item itself is untouched.
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"])
    )
    assert detail.json()["your_rating"] is None


async def test_rating_unknown_and_foreign_items_404(api, admin, rater):
    missing = await _set_rating(api, rater["tokens"], "00000000-0000-0000-0000-000000000000", 3)
    assert missing.status_code == 404

    other = await invited_user(api, admin, "ratingstranger", PASSWORD)
    theirs = await add_item(api, other["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    foreign = await _set_rating(api, rater["tokens"], theirs["id"], 3)
    assert foreign.status_code == 404


async def test_household_ratings_stay_per_member(api, admin):
    """A shared catalog, private opinions: each member sees only their own
    rating, exactly like completion times."""
    owner = await invited_user(api, admin, "ratingowner", PASSWORD)
    owner_ws = await personal_workspace(api, owner["tokens"])
    invite = await create_invite(api, owner["tokens"], owner_ws["id"])
    member = await make_user(api, _email("ratingmember"), PASSWORD, invite["token"])

    item = await add_item(
        api, owner["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]), workspace_id=owner_ws["id"]
    )

    # The owner rates it five stars; the member sees nothing yet.
    await _set_rating(api, owner["tokens"], item["id"], 5)
    as_member = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(member["tokens"])
    )
    assert as_member.status_code == 200
    assert as_member.json()["your_rating"] is None

    # The member disagrees — two stars — and neither view changes.
    await _set_rating(api, member["tokens"], item["id"], 2)
    for tokens, expected in ((owner["tokens"], 5), (member["tokens"], 2)):
        detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(tokens))
        assert detail.json()["your_rating"] == expected


async def test_completion_rating_upserts_and_never_clobbers(api, rater):
    item = await add_item(api, rater["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))

    # Rated at completion time (the natural capture point).
    await log_completion(api, rater["tokens"], item["id"], rating=4)
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"])
    )
    assert detail.json()["your_rating"] == 4

    # A re-do with a new opinion replaces the rating.
    await log_completion(api, rater["tokens"], item["id"], rating=2)
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"])
    )
    assert detail.json()["your_rating"] == 2

    # A later unrated completion leaves the standing opinion alone.
    await log_completion(api, rater["tokens"], item["id"])
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(rater["tokens"])
    )
    assert detail.json()["your_rating"] == 2


async def test_legacy_difficulty_field_is_ignored(api, rater):
    """Old clients/exports may still send difficulty_rating — accepted and
    dropped, never interpreted as a rating."""
    marker = uuid.uuid4().hex[:6]
    response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(rater["tokens"]),
        json={"puzzle": _puzzle(marker), "difficulty_rating": 3},
    )
    assert response.status_code == 201, response.text
    assert response.json()["your_rating"] is None
    assert "difficulty_rating" not in response.json()


async def test_export_carries_your_rating(api, rater):
    item = await add_item(api, rater["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    await _set_rating(api, rater["tokens"], item["id"], 5)

    response = await api.get("/api/v1/collection/export", headers=bearer(rater["tokens"]))
    assert response.status_code == 200
    rows = list(csv.DictReader(io.StringIO(response.text)))
    assert "your_rating" in rows[0]
    assert "difficulty_rating" not in rows[0]
    mine = next(row for row in rows if row["id"] == item["id"])
    assert mine["your_rating"] == "5"


async def test_import_applies_and_ignores_ratings(api, admin):
    importer = await invited_user(api, admin, "ratingimport", PASSWORD)
    marker = uuid.uuid4().hex[:6]

    # your_rating lands as the importer's own rating; the legacy
    # difficulty_rating column is accepted and ignored (old exports import
    # cleanly).
    content = (
        "brand,title,piece_count,your_rating,difficulty_rating\n"
        f"Brand {marker},Rated {marker},1000,4,\n"
        f"Brand {marker},Unrated {marker},500,,\n"
        f"Brand {marker},Legacy {marker},750,,3\n"
    )
    response = await api.post(
        "/api/v1/collection/import/csv",
        headers=bearer(importer["tokens"]),
        files={"file": ("collection.csv", content.encode(), "text/csv")},
    )
    assert response.status_code == 200, response.text
    assert response.json() == {"imported": 3, "failed": 0, "errors": []}

    listed = await api.get(
        "/api/v1/collection/items", headers=bearer(importer["tokens"]), params={"q": marker}
    )
    ratings = {i["puzzle"]["title"]: i["your_rating"] for i in listed.json()["items"]}
    assert ratings[f"Rated {marker}"] == 4
    assert ratings[f"Unrated {marker}"] is None
    assert ratings[f"Legacy {marker}"] is None

    # A bad rating value is a row error, not a batch abort.
    bad = f"brand,title,piece_count,your_rating\nBrand {marker},Bad {marker},100,9\n"
    response = await api.post(
        "/api/v1/collection/import/csv",
        headers=bearer(importer["tokens"]),
        files={"file": ("collection.csv", bad.encode(), "text/csv")},
    )
    assert response.status_code == 200
    report = response.json()
    assert report["imported"] == 0
    assert report["failed"] == 1
    assert "your_rating" in report["errors"][0]["reason"]


async def test_stats_summary_average_rating(api, admin):
    statuser = await invited_user(api, admin, "ratingstats", PASSWORD)
    summary = await api.get("/api/v1/stats/summary", headers=bearer(statuser["tokens"]))
    assert summary.json()["avg_rating"] is None  # nothing rated yet

    first = await add_item(api, statuser["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    second = await add_item(api, statuser["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    await _set_rating(api, statuser["tokens"], first["id"], 4)
    await _set_rating(api, statuser["tokens"], second["id"], 5)

    summary = await api.get("/api/v1/stats/summary", headers=bearer(statuser["tokens"]))
    assert summary.json()["avg_rating"] == 4.5

    # Ratings without completions count too — enjoyment is not a completion
    # property (v0.16 model).
    third = await add_item(api, statuser["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    await _set_rating(api, statuser["tokens"], third["id"], 3)
    summary = await api.get("/api/v1/stats/summary", headers=bearer(statuser["tokens"]))
    assert summary.json()["avg_rating"] == 4.0
