"""Speed-solve timers (build plan §7): pure math, the strict state machine,
accumulation from server-timestamped event streams, workspace scoping, and
the stop-logs-a-speed-completion path.

The API never accepts a client time (plan §13), so tests that need "a solve
that took a while" rewrite the server-written event rows directly in the DB
instead of sleeping or sending timestamps.
"""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.core.db import get_session_factory
from app.modules.timers import math as timer_math
from app.modules.timers.models import TimerEvent

from .conftest import add_item, bearer, invited_user, patch_item

PASSWORD = "correct-horse-battery"

T0 = datetime(2026, 12, 5, 18, 0, 0, tzinfo=UTC)


def _at(seconds: float) -> datetime:
    return T0 + timedelta(seconds=seconds)


# ---- Pure math (plan §7 "timer math": arbitrary timestamps, no database) -----


def test_active_seconds_single_session():
    events = [("start", _at(0)), ("stop", _at(600))]
    assert timer_math.active_seconds(events, _at(1000), running=False) == 600


def test_active_seconds_running_counts_open_interval_to_now():
    events = [("start", _at(0))]
    assert timer_math.active_seconds(events, _at(600), running=True) == 600
    assert timer_math.active_seconds(events, _at(600), running=False) == 0


def test_active_seconds_skips_paused_gaps():
    events = [
        ("start", _at(0)),
        ("pause", _at(600)),
        ("resume", _at(90_000)),
        ("stop", _at(90_600)),
    ]
    # A 24.75h paused gap never counts; only the two active intervals do.
    assert timer_math.active_seconds(events, _at(100_000), running=False) == 1200


def test_active_seconds_accumulates_many_sittings():
    events = [
        ("start", _at(0)),
        ("pause", _at(3600)),
        ("resume", _at(86_400)),
        ("pause", _at(90_000)),
        ("resume", _at(200_000)),
    ]
    assert timer_math.active_seconds(events, _at(200_600), running=True) == 3600 + 3600 + 600


def test_active_seconds_clamps_negative_intervals():
    events = [("start", _at(600)), ("pause", _at(0))]
    assert timer_math.active_seconds(events, _at(700), running=False) == 0


def test_active_seconds_ignores_stray_closers_and_empty_streams():
    assert timer_math.active_seconds([("stop", _at(20))], _at(30), running=True) == 0
    assert timer_math.active_seconds([], _at(30), running=True) == 0
    assert timer_math.active_seconds([], _at(30), running=False) == 0


# ---- API: state machine -------------------------------------------------------


@pytest.fixture
async def puzzler(api, admin):
    return await invited_user(api, admin, "puzzler", PASSWORD)


async def _start(client, tokens, item_id):
    return await client.post("/api/v1/timers", headers=bearer(tokens), json={"item_id": item_id})


async def _set_event_time(timer_id: uuid.UUID, event_type: str, occurred_at: datetime) -> None:
    """Rewrite the newest server-written event of a type directly in the DB."""
    async with get_session_factory()() as session:
        latest_id = (
            await session.execute(
                select(TimerEvent.id)
                .where(TimerEvent.timer_id == timer_id, TimerEvent.event_type == event_type)
                .order_by(TimerEvent.occurred_at.desc(), TimerEvent.id.desc())
                .limit(1)
            )
        ).scalar_one()
        await session.execute(
            update(TimerEvent).where(TimerEvent.id == latest_id).values(occurred_at=occurred_at)
        )
        await session.commit()


async def test_timer_lifecycle_state_machine(api, puzzler):
    item = await add_item(api, puzzler["tokens"])
    response = await _start(api, puzzler["tokens"], item["id"])
    assert response.status_code == 201, response.text
    timer = response.json()
    assert timer["status"] == "running"
    assert timer["item_id"] == item["id"]
    assert timer["item_title"] == "Blossom Bounty"
    assert timer["piece_count"] == 1000
    assert timer["active_seconds"] == 0
    assert timer["started_at"] is not None

    active = await api.get("/api/v1/timers/active", headers=bearer(puzzler["tokens"]))
    assert active.status_code == 200
    assert active.json()["id"] == timer["id"]

    # One active timer per user.
    assert (await _start(api, puzzler["tokens"], item["id"])).status_code == 409

    paused = await api.post(
        f"/api/v1/timers/{timer['id']}/pause", headers=bearer(puzzler["tokens"])
    )
    assert paused.status_code == 200
    assert paused.json()["status"] == "paused"
    # Paused still counts as active (a multi-evening solve is in progress).
    active = await api.get("/api/v1/timers/active", headers=bearer(puzzler["tokens"]))
    assert active.json()["status"] == "paused"

    # Strict state machine: double-pause is rejected while paused...
    assert (
        await api.post(f"/api/v1/timers/{timer['id']}/pause", headers=bearer(puzzler["tokens"]))
    ).status_code == 409

    resumed = await api.post(
        f"/api/v1/timers/{timer['id']}/resume", headers=bearer(puzzler["tokens"])
    )
    assert resumed.status_code == 200
    assert resumed.json()["status"] == "running"
    # ...and resume-while-running is rejected too.
    assert (
        await api.post(f"/api/v1/timers/{timer['id']}/resume", headers=bearer(puzzler["tokens"]))
    ).status_code == 409

    stopped = await api.post(
        f"/api/v1/timers/{timer['id']}/stop",
        headers=bearer(puzzler["tokens"]),
        json={"group_size": 2, "notes": "table solve"},
    )
    assert stopped.status_code == 200, stopped.text
    completion = stopped.json()["completion"]
    assert completion["mode"] == "speed"
    assert completion["item_id"] == item["id"]
    assert completion["piece_count"] == 1000
    assert completion["group_size"] == 2
    assert completion["notes"] == "table solve"
    assert completion["active_seconds"] >= 0

    # Finished timers accept nothing, ever.
    for action in ("pause", "resume"):
        assert (
            await api.post(
                f"/api/v1/timers/{timer['id']}/{action}", headers=bearer(puzzler["tokens"])
            )
        ).status_code == 409
    assert (
        await api.post(
            f"/api/v1/timers/{timer['id']}/stop", headers=bearer(puzzler["tokens"]), json={}
        )
    ).status_code == 409
    assert (
        await api.delete(f"/api/v1/timers/{timer['id']}", headers=bearer(puzzler["tokens"]))
    ).status_code == 409

    # No active timer remains; the speed completion is in the log.
    assert (
        await api.get("/api/v1/timers/active", headers=bearer(puzzler["tokens"]))
    ).status_code == 404
    completions = await api.get("/api/v1/completions", headers=bearer(puzzler["tokens"]))
    assert completion["id"] in [c["id"] for c in completions.json()]
    # A finished timer never blocks starting the next solve.
    assert (await _start(api, puzzler["tokens"], item["id"])).status_code == 201


async def test_stop_can_tag_competition_session(api, puzzler):
    """The finish form tags the session: competition solves log as
    mode=competition so the speed dashboard can show them separately."""
    item = await add_item(api, puzzler["tokens"])
    timer = (await _start(api, puzzler["tokens"], item["id"])).json()
    stopped = await api.post(
        f"/api/v1/timers/{timer['id']}/stop",
        headers=bearer(puzzler["tokens"]),
        json={"mode": "competition"},
    )
    assert stopped.status_code == 200, stopped.text
    assert stopped.json()["completion"]["mode"] == "competition"

    # Timer sessions are speed or competition only — casual solves are logged
    # through the completions endpoint, never the timer.
    again = (await _start(api, puzzler["tokens"], item["id"])).json()
    bad = await api.post(
        f"/api/v1/timers/{again['id']}/stop",
        headers=bearer(puzzler["tokens"]),
        json={"mode": "casual"},
    )
    assert bad.status_code == 422


async def test_active_seconds_accumulate_from_server_events(api, puzzler):
    """Two sittings across long pauses; stop computes the honest total."""
    # Anchor rewritten times well in the past so newly created events
    # (server now()) are always the newest of their type.
    t0 = datetime.now(UTC) - timedelta(hours=48)

    item = await add_item(api, puzzler["tokens"])
    timer = (await _start(api, puzzler["tokens"], item["id"])).json()
    timer_id = uuid.UUID(timer["id"])

    # Sitting 1: 600 active seconds, then a ~2h paused gap (never counted).
    await _set_event_time(timer_id, "start", t0)
    await api.post(f"/api/v1/timers/{timer_id}/pause", headers=bearer(puzzler["tokens"]))
    await _set_event_time(timer_id, "pause", t0 + timedelta(seconds=600))

    # Sitting 2: 1200 more active seconds, paused again, then stopped.
    await api.post(f"/api/v1/timers/{timer_id}/resume", headers=bearer(puzzler["tokens"]))
    await _set_event_time(timer_id, "resume", t0 + timedelta(seconds=8000))
    await api.post(f"/api/v1/timers/{timer_id}/pause", headers=bearer(puzzler["tokens"]))
    await _set_event_time(timer_id, "pause", t0 + timedelta(seconds=9200))

    stopped = await api.post(
        f"/api/v1/timers/{timer_id}/stop", headers=bearer(puzzler["tokens"]), json={}
    )
    assert stopped.status_code == 200, stopped.text
    completion = stopped.json()["completion"]
    # 600 + 1200 active seconds: the gap and the paused tail never count.
    assert completion["active_seconds"] == 1800
    assert completion["mode"] == "speed"
    assert completion["pieces_per_minute"] == 33.33  # 1000 pieces / 30 minutes


async def test_running_display_advances_and_freezes(api, puzzler, monkeypatch):
    """active_seconds is as-of-now while running and frozen while paused."""
    t0 = datetime.now(UTC) - timedelta(hours=48)
    item = await add_item(api, puzzler["tokens"])
    timer = (await _start(api, puzzler["tokens"], item["id"])).json()
    timer_id = uuid.UUID(timer["id"])
    await _set_event_time(timer_id, "start", t0)

    monkeypatch.setattr(timer_math, "now_utc", lambda: t0 + timedelta(seconds=600))
    active = (await api.get("/api/v1/timers/active", headers=bearer(puzzler["tokens"]))).json()
    assert active["status"] == "running"
    assert active["active_seconds"] == 600

    await api.post(f"/api/v1/timers/{timer_id}/pause", headers=bearer(puzzler["tokens"]))
    await _set_event_time(timer_id, "pause", t0 + timedelta(seconds=650))
    monkeypatch.setattr(timer_math, "now_utc", lambda: t0 + timedelta(seconds=90_000))
    active = (await api.get("/api/v1/timers/active", headers=bearer(puzzler["tokens"]))).json()
    assert active["status"] == "paused"
    # Frozen at the pause instant (650s), not grown to the 25h-later now.
    assert active["active_seconds"] == 650


async def test_discard_logs_no_completion(api, puzzler):
    item = await add_item(api, puzzler["tokens"])
    timer = (await _start(api, puzzler["tokens"], item["id"])).json()

    response = await api.delete(f"/api/v1/timers/{timer['id']}", headers=bearer(puzzler["tokens"]))
    assert response.status_code == 204
    assert (
        await api.get("/api/v1/timers/active", headers=bearer(puzzler["tokens"]))
    ).status_code == 404
    completions = await api.get("/api/v1/completions", headers=bearer(puzzler["tokens"]))
    assert completions.json() == []
    # The discarded (finished) timer cannot be discarded again.
    assert (
        await api.delete(f"/api/v1/timers/{timer['id']}", headers=bearer(puzzler["tokens"]))
    ).status_code == 409


async def test_start_rejects_unknown_and_untimable_items(api, puzzler):
    unknown = await _start(api, puzzler["tokens"], str(uuid.uuid4()))
    assert unknown.status_code == 404
    wishlist = await add_item(api, puzzler["tokens"], status="wishlist")
    assert (await _start(api, puzzler["tokens"], wishlist["id"])).status_code == 422
    traded = await add_item(api, puzzler["tokens"], status="traded_away")
    assert (await _start(api, puzzler["tokens"], traded["id"])).status_code == 422


async def test_unknown_timer_id_is_404(api, puzzler):
    response = await api.post(
        f"/api/v1/timers/{uuid.uuid4()}/pause", headers=bearer(puzzler["tokens"])
    )
    assert response.status_code == 404


async def test_stop_rejected_when_item_left_collection_mid_solve(api, puzzler):
    """Item moved to wishlist mid-solve: stop cannot log a completion (422).

    The stop's writes roll back, so the timer is still discardable afterwards.
    """
    item = await add_item(api, puzzler["tokens"])
    timer = (await _start(api, puzzler["tokens"], item["id"])).json()

    moved = await patch_item(api, puzzler["tokens"], item["id"], {"status": "wishlist"})
    assert moved.status_code == 200
    stopped = await api.post(
        f"/api/v1/timers/{timer['id']}/stop", headers=bearer(puzzler["tokens"]), json={}
    )
    assert stopped.status_code == 422
    assert (
        await api.delete(f"/api/v1/timers/{timer['id']}", headers=bearer(puzzler["tokens"]))
    ).status_code == 204


async def test_timers_are_workspace_scoped(api, admin):
    """A user outside the item's workspace never sees or touches its timers."""
    owner = await invited_user(api, admin, "tmrowner", PASSWORD)
    intruder = await invited_user(api, admin, "tmrintruder", PASSWORD)
    item = await add_item(api, owner["tokens"])
    timer = (await _start(api, owner["tokens"], item["id"])).json()

    assert (
        await api.get("/api/v1/timers/active", headers=bearer(intruder["tokens"]))
    ).status_code == 404
    assert (
        await api.post(f"/api/v1/timers/{timer['id']}/pause", headers=bearer(intruder["tokens"]))
    ).status_code == 404
    assert (
        await api.post(f"/api/v1/timers/{timer['id']}/resume", headers=bearer(intruder["tokens"]))
    ).status_code == 404
    assert (
        await api.post(
            f"/api/v1/timers/{timer['id']}/stop", headers=bearer(intruder["tokens"]), json={}
        )
    ).status_code == 404
    assert (
        await api.delete(f"/api/v1/timers/{timer['id']}", headers=bearer(intruder["tokens"]))
    ).status_code == 404

    # The owner's timer is untouched.
    active = (await api.get("/api/v1/timers/active", headers=bearer(owner["tokens"]))).json()
    assert active["id"] == timer["id"]
    assert active["status"] == "running"


# ---- Status follows the timer (v0.21) ----------------------------------------


async def test_starting_a_timer_flips_the_item_in_progress(api, puzzler):
    """A started timer means work has begun: unopened and completed items
    become in_progress on their own, lent_out keeps its loan record, and an
    already-in-progress item is untouched."""
    tokens = puzzler["tokens"]
    item = await add_item(api, tokens)

    # unopened → in_progress the moment the timer starts.
    assert item["status"] == "unopened"
    started = await _start(api, tokens, item["id"])
    assert started.status_code == 201, started.text
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(tokens))
    assert detail.json()["status"] == "in_progress"

    # Stop the solve (logs a completion → completed), discard the timer slot,
    # then pull the finished puzzle out again: completed → in_progress.
    stopped = await api.post(
        f"/api/v1/timers/{started.json()['id']}/stop",
        headers=bearer(tokens),
        json={"mode": "speed", "group_size": 1},
    )
    assert stopped.status_code == 200, stopped.text
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(tokens))
    assert detail.json()["status"] == "completed"

    restart = await _start(api, tokens, item["id"])
    assert restart.status_code == 201, restart.text
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(tokens))
    assert detail.json()["status"] == "in_progress"
    discarded = await api.delete(f"/api/v1/timers/{restart.json()['id']}", headers=bearer(tokens))
    assert discarded.status_code in (200, 204), discarded.text

    # A lent puzzle keeps its loan — timing it must not wipe the record.
    lent = await add_item(api, tokens)
    loaned = await patch_item(api, tokens, lent["id"], {"status": "lent_out", "borrower": "Sam"})
    assert loaned.status_code == 200, loaned.text
    timed_lent = await _start(api, tokens, lent["id"])
    assert timed_lent.status_code == 201, timed_lent.text
    detail = await api.get(f"/api/v1/collection/items/{lent['id']}", headers=bearer(tokens))
    assert detail.json()["status"] == "lent_out"
    assert detail.json()["borrower"] == "Sam"
