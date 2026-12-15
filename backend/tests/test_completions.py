"""Completions: logging, listing, deletion, and the not-completable rules."""

import uuid

import pytest

from app.core.events import bus
from tests.conftest import add_item, bearer, invited_user, log_completion

PASSWORD = "puzzlelover123"


@pytest.fixture(scope="session")
async def solver(api, admin):
    return await invited_user(api, admin, "solver", PASSWORD)


def _puzzle(suffix: str, piece_count: int = 1000) -> dict:
    return {"brand": f"Brand {suffix}", "title": f"Title {suffix}", "piece_count": piece_count}


async def test_log_completion_computes_pieces_per_minute(api, solver):
    item = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    completion = await log_completion(
        api,
        solver["tokens"],
        item["id"],
        active_seconds=6000,  # 100 minutes for 1000 pieces
        mode="casual",
        group_size=2,
        notes="With Sam",
    )
    assert completion["piece_count"] == 1000
    assert completion["pieces_per_minute"] == 10.0
    assert completion["mode"] == "casual"
    assert completion["group_size"] == 2

    # The item card reflects the completion count.
    detail = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(solver["tokens"])
    )
    assert detail.json()["completions_count"] == 1


async def test_untimed_completion_has_zero_rate(api, solver):
    item = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    completion = await log_completion(api, solver["tokens"], item["id"], active_seconds=0)
    assert completion["pieces_per_minute"] == 0.0


async def test_completion_without_time_is_untimed(api, solver):
    """Time is optional: omitting active_seconds logs an untimed completion."""
    item = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    response = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={"item_id": item["id"], "finished_at": "2025-12-01"},
    )
    assert response.status_code == 201, response.text
    completion = response.json()
    assert completion["active_seconds"] == 0
    assert completion["pieces_per_minute"] == 0.0
    assert completion["mode"] == "casual"


async def test_list_completions_and_filter_by_item(api, solver):
    marker = uuid.uuid4().hex[:6]
    first = await add_item(api, solver["tokens"], puzzle=_puzzle(f"{marker}a"))
    second = await add_item(api, solver["tokens"], puzzle=_puzzle(f"{marker}b"))
    await log_completion(api, solver["tokens"], first["id"], finished_at="2025-11-01")
    await log_completion(api, solver["tokens"], second["id"], finished_at="2025-12-15")
    await log_completion(api, solver["tokens"], first["id"], finished_at="2025-12-20")

    everything = await api.get("/api/v1/completions", headers=bearer(solver["tokens"]))
    assert everything.status_code == 200
    assert len(everything.json()) >= 3

    only_first = await api.get(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        params={"item_id": first["id"]},
    )
    assert only_first.status_code == 200
    completions = only_first.json()
    assert {c["item_id"] for c in completions} == {first["id"]}
    # Newest first.
    assert [c["finished_at"] for c in completions] == ["2025-12-20", "2025-11-01"]


async def test_delete_completion(api, solver):
    item = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    completion = await log_completion(api, solver["tokens"], item["id"])
    deleted = await api.delete(
        f"/api/v1/completions/{completion['id']}", headers=bearer(solver["tokens"])
    )
    assert deleted.status_code == 204
    again = await api.delete(
        f"/api/v1/completions/{completion['id']}", headers=bearer(solver["tokens"])
    )
    assert again.status_code == 404
    listing = await api.get(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        params={"item_id": item["id"]},
    )
    assert listing.json() == []


async def test_log_on_unknown_or_foreign_item_404(api, admin, solver):
    missing = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={
            "item_id": "00000000-0000-0000-0000-000000000000",
            "finished_at": "2025-12-01",
            "active_seconds": 60,
        },
    )
    assert missing.status_code == 404

    other = await invited_user(api, admin, "foreignc", PASSWORD)
    foreign_item = await add_item(api, other["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    foreign = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={
            "item_id": foreign_item["id"],
            "finished_at": "2025-12-01",
            "active_seconds": 60,
        },
    )
    assert foreign.status_code == 404
    # And the foreign completion list does not leak to solver.
    others = await api.get("/api/v1/completions", headers=bearer(solver["tokens"]))
    assert foreign_item["id"] not in [c["item_id"] for c in others.json()]


async def test_wishlist_and_traded_away_items_not_completable(api, solver):
    wishlist = await add_item(
        api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]), status="wishlist"
    )
    denied = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={"item_id": wishlist["id"], "finished_at": "2025-12-01", "active_seconds": 60},
    )
    assert denied.status_code == 422

    traded = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    await api.patch(
        f"/api/v1/collection/items/{traded['id']}",
        headers=bearer(solver["tokens"]),
        json={"status": "traded_away"},
    )
    denied = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={"item_id": traded["id"], "finished_at": "2025-12-01", "active_seconds": 60},
    )
    assert denied.status_code == 422


async def test_invalid_completion_payloads_rejected(api, solver):
    item = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    bad_mode = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={
            "item_id": item["id"],
            "finished_at": "2025-12-01",
            "active_seconds": 60,
            "mode": "blitz",
        },
    )
    assert bad_mode.status_code == 422
    negative = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={
            "item_id": item["id"],
            "finished_at": "2025-12-01",
            "active_seconds": -1,
        },
    )
    assert negative.status_code == 422
    solo_zero = await api.post(
        "/api/v1/completions",
        headers=bearer(solver["tokens"]),
        json={
            "item_id": item["id"],
            "finished_at": "2025-12-01",
            "active_seconds": 60,
            "group_size": 0,
        },
    )
    assert solo_zero.status_code == 422


async def test_completion_logged_event_published(api, solver):
    """The bus event is the extension point (recommendations, Phase 5)."""
    events: list[dict] = []

    async def handler(payload: dict) -> None:
        events.append(payload)

    bus.subscribe("completion.logged", handler)
    item = await add_item(
        api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6], piece_count=1500)
    )
    await log_completion(api, solver["tokens"], item["id"], active_seconds=9000)

    mine = [e for e in events if e["item_id"] == item["id"]]
    assert len(mine) == 1
    assert mine[0]["piece_count"] == 1500
    assert mine[0]["active_seconds"] == 9000
    assert mine[0]["mode"] == "casual"


async def _item_status(api, tokens, item_id: str) -> dict:
    detail = await api.get(f"/api/v1/collection/items/{item_id}", headers=bearer(tokens))
    assert detail.status_code == 200, detail.text
    body = detail.json()
    return {"status": body["status"], "borrower": body["borrower"]}


async def test_logged_completion_flips_item_to_completed(api, solver):
    """v0.17: logging a completion updates the item's status — no separate
    trip to the status dropdown."""
    item = await add_item(api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]))
    await log_completion(api, solver["tokens"], item["id"])
    state = await _item_status(api, solver["tokens"], item["id"])
    assert state["status"] == "completed"

    # In-progress and lent-out items land there too; already-completed items
    # are untouched (no updated_at churn on re-solves).
    item = await add_item(
        api, solver["tokens"], puzzle=_puzzle(uuid.uuid4().hex[:6]), status="in_progress"
    )
    await log_completion(api, solver["tokens"], item["id"])
    assert (await _item_status(api, solver["tokens"], item["id"]))["status"] == "completed"
    before = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(solver["tokens"])
    )
    await log_completion(api, solver["tokens"], item["id"])
    after = await api.get(
        f"/api/v1/collection/items/{item['id']}", headers=bearer(solver["tokens"])
    )
    assert after.json()["updated_at"] == before.json()["updated_at"]


async def test_completion_from_lent_out_clears_lending_fields(api, solver):
    """Finishing a lent-out puzzle follows the lent-out lifecycle: completed
    status clears the borrower and the lent-since date."""
    item = await add_item(
        api,
        solver["tokens"],
        puzzle=_puzzle(uuid.uuid4().hex[:6]),
        status="lent_out",
        borrower="Sam",
    )
    await log_completion(api, solver["tokens"], item["id"])
    state = await _item_status(api, solver["tokens"], item["id"])
    assert state["status"] == "completed"
    assert state["borrower"] is None
