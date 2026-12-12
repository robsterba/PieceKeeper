"""Phase 4 catalog community features (plan §12): the verification state
machine, contribution rights, moderation flags, and superuser dedupe/merge.

These are the phase's named test focus: "contribution rights, verification
state machine" — every transition and right is pinned here.
"""

import uuid

from .conftest import add_item, bearer, invited_user, log_completion, personal_workspace

PASSWORD = "correct-horse-battery"


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


async def _community_entry(api, contributor: dict, **puzzle_fields) -> dict:
    """Contributor adds a puzzle with a barcode; returns the catalog puzzle."""
    puzzle = {
        "brand": "Cobble Hill",
        "title": f"Harbour Lights {_suffix()}",
        "piece_count": 750,
        "barcode": f"9{_suffix()}",
    }
    puzzle.update(puzzle_fields)
    item = await add_item(api, contributor["tokens"], puzzle=puzzle)
    return item["puzzle"]


async def test_scan_to_confirm_verifies_a_community_entry(api, admin):
    contributor = await invited_user(api, admin, "conf1", PASSWORD)
    confirmer = await invited_user(api, admin, "conf2", PASSWORD)
    puzzle = await _community_entry(api, contributor)

    assert puzzle["verified"] is False
    contributor_ws = await personal_workspace(api, contributor["tokens"])
    assert puzzle["workspace_id"] == contributor_ws["id"]

    # The contributor may not self-verify their own contribution.
    own = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(contributor["tokens"])
    )
    assert own.status_code == 403, own.text
    assert own.json()["detail"].startswith("You cannot verify")

    # A second puzzler scanning the same barcode converges on one entry.
    other = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(confirmer["tokens"])
    )
    assert other.status_code == 200, other.text
    verified = other.json()
    assert verified["verified"] is True
    assert verified["verified_by_user_id"] == confirmer["user"]["id"]
    assert verified["verified_at"] is not None

    # Already verified: immutable (409), for both repeat and new confirmers.
    repeat = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(confirmer["tokens"])
    )
    assert repeat.status_code == 409

    # The lookup pipeline now reports the entry as a verified catalog match.
    lookup = await api.get(
        f"/api/v1/catalog/lookup?barcode={puzzle['barcode']}",
        headers=bearer(admin["tokens"]),
    )
    assert lookup.status_code == 200
    body = lookup.json()
    assert body["status"] == "found"
    assert body["source"] == "catalog"
    assert body["confidence"] == 1.0
    assert body["puzzle"]["id"] == puzzle["id"]


async def test_superuser_verifies_any_entry(api, admin):
    """Admin verification (v0.9.2): superusers may confirm any unverified
    entry — including their own workspace's contribution, which regular
    contributors must leave for a second puzzler."""
    puzzle = await _community_entry(api, admin)
    assert puzzle["verified"] is False

    response = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm",
        headers=bearer(admin["tokens"]),
    )
    assert response.status_code == 200, response.text
    verified = response.json()
    assert verified["verified"] is True
    assert verified["verified_by_user_id"] == admin["user"]["id"]


async def test_confirm_requires_authentication(api, admin):
    contributor = await invited_user(api, admin, "conf3", PASSWORD)
    puzzle = await _community_entry(api, contributor)
    response = await api.post(f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm")
    assert response.status_code == 401


async def test_confirm_unknown_puzzle(api, admin):
    response = await api.post(
        f"/api/v1/catalog/puzzles/{uuid.uuid4()}/confirm", headers=bearer(admin["tokens"])
    )
    assert response.status_code == 404


async def test_contributor_correction_keeps_entry_unverified(api, admin):
    contributor = await invited_user(api, admin, "corr1", PASSWORD)
    puzzle = await _community_entry(api, contributor, artist=None)

    response = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(contributor["tokens"]),
        json={
            "artist": "Kim Wiggins",
            "dimensions": "68 x 48 cm",
            # Stored image URLs render on the HTTPS SPA: a plain-http source
            # would be mixed content in every browser, so it is upgraded.
            "image_url": "http://img.example.com/box.jpg",
        },
    )
    assert response.status_code == 200, response.text
    corrected = response.json()
    assert corrected["artist"] == "Kim Wiggins"
    assert corrected["dimensions"] == "68 x 48 cm"
    assert corrected["image_url"] == "https://img.example.com/box.jpg"
    assert corrected["verified"] is False
    assert corrected["verified_at"] is None


async def test_stranger_correction_verifies_the_entry(api, admin):
    contributor = await invited_user(api, admin, "corr2", PASSWORD)
    stranger = await invited_user(api, admin, "corr3", PASSWORD)
    puzzle = await _community_entry(api, contributor, piece_count=1001)

    # A wrong piece count is the classic unverified-entry problem; the
    # corrector has the box in hand, so the correction also verifies.
    response = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(stranger["tokens"]),
        json={"piece_count": 1000},
    )
    assert response.status_code == 200, response.text
    corrected = response.json()
    assert corrected["piece_count"] == 1000
    assert corrected["verified"] is True
    assert corrected["verified_by_user_id"] == stranger["user"]["id"]


async def test_correction_of_verified_entry_is_rejected(api, admin):
    contributor = await invited_user(api, admin, "corr4", PASSWORD)
    puzzle = await _community_entry(api, contributor)
    confirm = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/confirm", headers=bearer(admin["tokens"])
    )
    assert confirm.status_code == 200

    # Regular users still get the immutability rule (v0.2.0 made verified
    # entries editable for superusers only).
    response = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(contributor["tokens"]),
        json={"piece_count": 500},
    )
    assert response.status_code == 409
    assert "flag it" in response.json()["detail"]


async def test_correction_validates_fields(api, admin):
    contributor = await invited_user(api, admin, "corr5", PASSWORD)
    puzzle = await _community_entry(api, contributor)
    response = await api.patch(
        f"/api/v1/catalog/puzzles/{puzzle['id']}",
        headers=bearer(contributor["tokens"]),
        json={"piece_count": 0},
    )
    assert response.status_code == 422


async def test_flag_lifecycle_and_superuser_triage(api, admin):
    user_a = await invited_user(api, admin, "flag1", PASSWORD)
    user_b = await invited_user(api, admin, "flag2", PASSWORD)
    puzzle = await _community_entry(api, user_a)

    flag = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/flags",
        headers=bearer(user_a["tokens"]),
        json={"reason": "Wrong piece count on the box"},
    )
    assert flag.status_code == 201, flag.text
    flag_id = flag.json()["id"]

    # One open flag per user per puzzle.
    repeat = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/flags",
        headers=bearer(user_a["tokens"]),
        json={"reason": "still wrong"},
    )
    assert repeat.status_code == 409

    # A second user may flag the same entry.
    second = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/flags",
        headers=bearer(user_b["tokens"]),
        json={"reason": "Title has a typo"},
    )
    assert second.status_code == 201

    # Triage is superuser-only.
    forbidden = await api.get("/api/v1/catalog/flags", headers=bearer(user_a["tokens"]))
    assert forbidden.status_code == 403

    listed = await api.get("/api/v1/catalog/flags", headers=bearer(admin["tokens"]))
    assert listed.status_code == 200
    flags = listed.json()
    assert len(flags) == 2
    assert flags[0]["puzzle"]["id"] == puzzle["id"]
    assert {f["flag"]["reason"] for f in flags} == {
        "Wrong piece count on the box",
        "Title has a typo",
    }

    # Dismiss: superuser-only, idempotent-404 afterwards.
    denied = await api.delete(f"/api/v1/catalog/flags/{flag_id}", headers=bearer(user_b["tokens"]))
    assert denied.status_code == 403
    dismiss = await api.delete(f"/api/v1/catalog/flags/{flag_id}", headers=bearer(admin["tokens"]))
    assert dismiss.status_code == 204
    gone = await api.delete(f"/api/v1/catalog/flags/{flag_id}", headers=bearer(admin["tokens"]))
    assert gone.status_code == 404

    listed = await api.get("/api/v1/catalog/flags", headers=bearer(admin["tokens"]))
    assert len(listed.json()) == 1


async def test_flag_requires_a_reason_and_a_known_puzzle(api, admin):
    user = await invited_user(api, admin, "flag3", PASSWORD)
    puzzle = await _community_entry(api, user)
    empty = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle['id']}/flags",
        headers=bearer(user["tokens"]),
        json={"reason": "  "},
    )
    assert empty.status_code == 422
    unknown = await api.post(
        f"/api/v1/catalog/puzzles/{uuid.uuid4()}/flags",
        headers=bearer(user["tokens"]),
        json={"reason": "anything"},
    )
    assert unknown.status_code == 404


async def _arrange_duplicates(api, admin):
    """Two catalog entries with the same text fields but different barcodes:
    the way duplicates actually arise (barcode always wins the dedupe lookup).
    """
    text = {"brand": "Educa", "title": f"Mouse Bookshop {_suffix()}", "piece_count": 500}
    keeper = await add_item(api, admin["tokens"], puzzle={**text})  # no barcode
    dup = await invited_user(api, admin, "dup", PASSWORD)
    dup_item = await add_item(
        api,
        dup["tokens"],
        puzzle={**text, "barcode": f"8{_suffix()}"},
    )
    return keeper, dup, dup_item


async def test_duplicates_listing_is_superuser_only(api, admin):
    keeper, dup, _dup_item = await _arrange_duplicates(api, admin)

    forbidden = await api.get("/api/v1/catalog/duplicates", headers=bearer(dup["tokens"]))
    assert forbidden.status_code == 403

    listed = await api.get("/api/v1/catalog/duplicates", headers=bearer(admin["tokens"]))
    assert listed.status_code == 200
    groups = [g for g in listed.json() if keeper["puzzle"]["id"] in {p["id"] for p in g["puzzles"]}]
    assert len(groups) == 1
    group = groups[0]
    assert group["piece_count"] == 500
    assert len(group["puzzles"]) == 2


async def test_merge_repoints_items_and_carries_history(api, admin):
    keeper, dup, dup_item = await _arrange_duplicates(api, admin)
    keeper_puzzle = keeper["puzzle"]
    dup_puzzle = dup_item["puzzle"]

    # Workspace collision: the duplicate's owner also owns the keeper puzzle.
    kept_response = await api.post(
        "/api/v1/collection/items",
        headers=bearer(dup["tokens"]),
        json={"puzzle_id": keeper_puzzle["id"]},
    )
    assert kept_response.status_code == 201, kept_response.text
    kept_item = kept_response.json()
    await log_completion(api, dup["tokens"], dup_item["id"])
    # Verification carries over when the duplicate was verified.
    confirm = await api.post(
        f"/api/v1/catalog/puzzles/{dup_puzzle['id']}/confirm", headers=bearer(admin["tokens"])
    )
    assert confirm.status_code == 200

    forbidden = await api.post(
        f"/api/v1/catalog/puzzles/{dup_puzzle['id']}/merge",
        headers=bearer(dup["tokens"]),
        json={"into": keeper_puzzle["id"]},
    )
    assert forbidden.status_code == 403

    self_merge = await api.post(
        f"/api/v1/catalog/puzzles/{dup_puzzle['id']}/merge",
        headers=bearer(admin["tokens"]),
        json={"into": dup_puzzle["id"]},
    )
    assert self_merge.status_code == 400

    merged = await api.post(
        f"/api/v1/catalog/puzzles/{dup_puzzle['id']}/merge",
        headers=bearer(admin["tokens"]),
        json={"into": keeper_puzzle["id"]},
    )
    assert merged.status_code == 200, merged.text
    target = merged.json()

    # The duplicate is gone; its barcode and verification moved to the keeper.
    old = await api.get(
        f"/api/v1/catalog/puzzles/{dup_puzzle['id']}", headers=bearer(admin["tokens"])
    )
    assert old.status_code == 404
    assert target["barcode"] == dup_puzzle["barcode"]
    assert target["verified"] is True

    # Colliding workspace: the kept item remains with the duplicate's
    # completion history; the duplicate item is gone. (The user is a member
    # of two workspaces, so filter by item identity, not by puzzle.)
    items = await api.get("/api/v1/collection/items", headers=bearer(dup["tokens"]))
    assert items.status_code == 200
    by_id = {i["id"]: i for i in items.json()["items"]}
    assert dup_item["id"] not in by_id
    merged_kept = by_id[kept_item["id"]]
    assert merged_kept["puzzle"]["id"] == target["id"]
    assert merged_kept["completions_count"] == 1

    # The keeper's own item keeps its completion history untouched.
    detail = await api.get(
        f"/api/v1/collection/items/{keeper['id']}", headers=bearer(admin["tokens"])
    )
    assert detail.status_code == 200
    assert detail.json()["puzzle"]["id"] == target["id"]

    # The duplicates list no longer reports the pair.
    listed = await api.get("/api/v1/catalog/duplicates", headers=bearer(admin["tokens"]))
    groups = [g for g in listed.json() if target["id"] in {p["id"] for p in g["puzzles"]}]
    assert groups == []
