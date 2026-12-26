"""Timers service: server-authoritative speed-solve sessions (plan §7).

The state machine is strict — running may pause or stop; paused may resume or
stop; finished accepts nothing — and every event's timestamp is written by
the server (§13: never trust client clocks). Stopping a timer logs the
completion through the completions service, so its validation, the
``completion.logged`` bus event, and workspace scoping all apply unchanged.
"""

import uuid
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.collection.models import CollectionItem
from app.modules.completions.models import MODE_SPEED, Completion
from app.modules.completions.schemas import CompletionCreate
from app.modules.timers import math as timer_math
from app.modules.timers.models import (
    TIMER_EVENT_PAUSE,
    TIMER_EVENT_RESUME,
    TIMER_EVENT_START,
    TIMER_EVENT_STOP,
    TIMER_FINISHED,
    TIMER_PAUSED,
    TIMER_RUNNING,
    Timer,
    TimerEvent,
)
from app.modules.timers.schemas import TimerMode, TimerOut

ACTIVE_STATUSES = (TIMER_RUNNING, TIMER_PAUSED)


class TimerNotFound(Exception):
    """No such timer, or its item is not in any of the user's workspaces."""


class TimerAlreadyActive(Exception):
    """The user already has a running or paused timer (one at a time)."""


class TimerStateError(Exception):
    """The event does not follow from the timer's current state."""


class ItemNotTimable(Exception):
    """The item's status cannot be timed (wishlist, traded away)."""


async def _get_scoped_timer(
    session: AsyncSession, user_id: uuid.UUID, timer_id: uuid.UUID
) -> Timer:
    """A timer visible through the user's workspaces (plan §5 scoping)."""
    from app.modules.collection import service as collection_service

    timer = await session.get(Timer, timer_id)
    if timer is not None:
        info = await collection_service.get_item_info(session, timer.item_id, user_id)
    else:
        info = None
    if timer is None or info is None:
        raise TimerNotFound()
    return timer


async def _events(session: AsyncSession, timer_id: uuid.UUID) -> list[tuple[str, datetime]]:
    stmt = (
        select(TimerEvent.event_type, TimerEvent.occurred_at)
        .where(TimerEvent.timer_id == timer_id)
        .order_by(TimerEvent.occurred_at.asc(), TimerEvent.id.asc())
    )
    return [
        (event_type, occurred_at) for event_type, occurred_at in (await session.execute(stmt)).all()
    ]


async def get_active_timer(session: AsyncSession, user_id: uuid.UUID) -> Timer | None:
    """The user's one active (running or paused) timer, if any."""
    from app.modules.workspace import service as workspace_service

    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return None
    stmt = (
        select(Timer)
        .join(CollectionItem, CollectionItem.id == Timer.item_id)
        .where(
            Timer.user_id == user_id,
            Timer.status.in_(ACTIVE_STATUSES),
            CollectionItem.workspace_id.in_(workspace_ids),
        )
        .order_by(Timer.created_at.desc())
        .limit(1)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def timer_out(session: AsyncSession, timer: Timer) -> TimerOut:
    """TimerOut with server-computed active seconds as of now."""
    from app.modules.collection import service as collection_service

    events = await _events(session, timer.id)
    now = timer_math.now_utc()
    _item, puzzle = await collection_service.get_item_pair(session, timer.item_id)
    started_at = events[0][1] if events else timer.created_at
    return TimerOut(
        id=timer.id,
        item_id=timer.item_id,
        item_title=puzzle.title,
        piece_count=puzzle.piece_count,
        status=timer.status,
        active_seconds=timer_math.active_seconds(
            events, now, running=timer.status == TIMER_RUNNING
        ),
        started_at=started_at,
        created_at=timer.created_at,
    )


async def start_timer(session: AsyncSession, user_id: uuid.UUID, item_id: uuid.UUID) -> Timer:
    """Start timing an item; at most one active timer per user."""
    from app.modules.collection import service as collection_service
    from app.modules.completions.service import NOT_COMPLETABLE_STATUSES

    if await get_active_timer(session, user_id) is not None:
        raise TimerAlreadyActive()
    info = await collection_service.get_item_info(session, item_id, user_id)
    if info is None:
        raise TimerNotFound()
    if info.status in NOT_COMPLETABLE_STATUSES:
        raise ItemNotTimable()

    # v0.21: a started timer means the puzzle is being worked on — the shelf
    # status follows (unopened/completed → in_progress), mirroring the
    # completion rule. Lent_out keeps its loan record untouched.
    await collection_service.mark_in_progress(session, item_id)

    timer = Timer(item_id=item_id, user_id=user_id, status=TIMER_RUNNING)
    session.add(timer)
    await session.flush()
    session.add(TimerEvent(timer_id=timer.id, event_type=TIMER_EVENT_START))
    await session.commit()
    return timer


async def _record_event(
    session: AsyncSession,
    user_id: uuid.UUID,
    timer_id: uuid.UUID,
    event_type: str,
    *,
    requires_status: str,
    next_status: str,
) -> Timer:
    """Shared state-machine step: validate current status, append event, commit."""
    timer = await _get_scoped_timer(session, user_id, timer_id)
    if timer.status != requires_status:
        raise TimerStateError(f"Cannot {event_type} a {timer.status} timer")
    timer.status = next_status
    session.add(TimerEvent(timer_id=timer.id, event_type=event_type))
    await session.commit()
    return timer


async def pause_timer(session: AsyncSession, user_id: uuid.UUID, timer_id: uuid.UUID) -> Timer:
    return await _record_event(
        session,
        user_id,
        timer_id,
        TIMER_EVENT_PAUSE,
        requires_status=TIMER_RUNNING,
        next_status=TIMER_PAUSED,
    )


async def resume_timer(session: AsyncSession, user_id: uuid.UUID, timer_id: uuid.UUID) -> Timer:
    return await _record_event(
        session,
        user_id,
        timer_id,
        TIMER_EVENT_RESUME,
        requires_status=TIMER_PAUSED,
        next_status=TIMER_RUNNING,
    )


async def discard_timer(session: AsyncSession, user_id: uuid.UUID, timer_id: uuid.UUID) -> None:
    """Throw the timing away without logging a completion."""
    timer = await _get_scoped_timer(session, user_id, timer_id)
    if timer.status == TIMER_FINISHED:
        raise TimerStateError("Cannot discard a finished timer")
    timer.status = TIMER_FINISHED
    await session.commit()


async def stop_timer(
    session: AsyncSession,
    user_id: uuid.UUID,
    timer_id: uuid.UUID,
    *,
    mode: TimerMode = MODE_SPEED,
    group_size: int = 1,
    notes: str | None = None,
) -> tuple[Timer, Completion, int]:
    """Stop the timer and log its completion (plan §7).

    The session is tagged speed or competition so the speed dashboard can
    show competition stats on their own or aggregated with speed runs.
    Returns (timer, completion, piece_count). The completion is created
    through the completions service so validation, the event bus, and stats
    stay in one place; its commit carries the timer's finished state in the
    same transaction. Active time comes from the event stream — including
    the interval up to the stop event — never from the client.
    """
    from app.modules.completions import service as completions_service

    timer = await _get_scoped_timer(session, user_id, timer_id)
    if timer.status == TIMER_FINISHED:
        raise TimerStateError("Cannot stop a finished timer")

    session.add(TimerEvent(timer_id=timer.id, event_type=TIMER_EVENT_STOP))
    timer.status = TIMER_FINISHED
    timer.finished_at = datetime.now(UTC)
    await session.flush()

    elapsed = timer_math.active_seconds(
        await _events(session, timer.id), timer_math.now_utc(), running=False
    )
    completion, piece_count = await completions_service.log_completion(
        session,
        user_id,
        CompletionCreate(
            item_id=timer.item_id,
            finished_at=datetime.now(UTC).date(),
            active_seconds=elapsed,
            mode=mode,
            group_size=group_size,
            notes=notes,
        ),
    )
    return timer, completion, piece_count
