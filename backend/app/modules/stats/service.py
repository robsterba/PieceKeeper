"""Stats service: aggregations over the current user's completions.

Module boundary note (same documented exception as completions): this module
imports other modules' tables read-only for aggregation. All math lives here
as pure functions so it is unit-testable without a database.
"""

import uuid
from collections.abc import Sequence
from datetime import date
from typing import NamedTuple

from sqlalchemy import case, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalog.models import Puzzle
from app.modules.collection.models import CollectionItem, ItemRating
from app.modules.completions.models import (
    MODE_COMPETITION,
    MODE_SPEED,
    Completion,
    Photo,
)
from app.modules.completions.service import photo_out, pieces_per_minute
from app.modules.stats.schemas import (
    BucketOut,
    SpeedHistoryOut,
    SpeedMode,
    SpeedPointOut,
    SpeedRecordOut,
    SpeedStatsOut,
    StatsSummaryOut,
)
from app.modules.workspace import service as workspace_service

# Piece-count buckets used across dashboards (build plan §4: compare times
# across sizes via pieces/min, not raw time).
BUCKETS: tuple[tuple[int, int | None, str], ...] = (
    (0, 499, "<500"),
    (500, 999, "500-999"),
    (1000, 1499, "1000-1499"),
    (1500, 1999, "1500-1999"),
    (2000, 2999, "2000-2999"),
    (3000, None, "3000+"),
)


def bucket_label(piece_count: int) -> str:
    """Bucket label for a piece count (pure; unit-tested)."""
    for low, high, label in BUCKETS:
        if high is None or low <= piece_count <= high:
            return label
    return BUCKETS[-1][2]


def _bucket_case():
    # CASE producing the bucket label; ranges are disjoint so order is safe.
    conditions = [
        (
            Puzzle.piece_count >= low if high is None else Puzzle.piece_count.between(low, high),
            label,
        )
        for low, high, label in BUCKETS
    ]
    return case(*conditions)


async def summary(session: AsyncSession, user_id: uuid.UUID) -> StatsSummaryOut:
    """Aggregate the user's own completions overall and per piece-count bucket.

    Household (v0.8.0): only completions attributed to this user, across all
    their workspaces. A spouse's completions never appear here unless they
    switched share_stats on (then they are viewed explicitly, not merged).
    """
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    return await summary_for_workspaces(session, workspace_ids, completion_user_id=user_id)


class StatsNotShared(Exception):
    """The target member keeps their stats private (no shared workspace with
    share_stats on). Maps to 403."""


async def shared_summary(
    session: AsyncSession, requester_id: uuid.UUID, target_id: uuid.UUID
) -> StatsSummaryOut:
    """View another member's stats: allowed only in workspaces where both are
    members and the target's membership has share_stats on. The scope is the
    target's completions *in those shared workspaces* — their personal
    workspace stays out of view."""
    workspace_ids = await workspace_service.shared_stats_workspace_ids(
        session, requester_id, target_id
    )
    if not workspace_ids:
        raise StatsNotShared()
    return await summary_for_workspaces(session, workspace_ids, completion_user_id=target_id)


async def summary_for_workspaces(
    session: AsyncSession,
    workspace_ids: list[uuid.UUID],
    *,
    completion_user_id: uuid.UUID | None = None,
) -> StatsSummaryOut:
    """Aggregate completions for a set of workspaces (service interface used
    by the sharing module for public stats share links).

    ``completion_user_id`` scopes the aggregation to one member's rows: the
    household privacy rule. Public stats links pass the link creator; a
    NULL creator (account deleted, rows cascaded) has nothing left to scope.
    """
    zero = StatsSummaryOut(
        completions=0,
        total_active_seconds=0,
        total_pieces=0,
        pieces_per_minute=0.0,
        by_bucket=[
            BucketOut(
                label=label,
                completions=0,
                total_active_seconds=0,
                total_pieces=0,
                pieces_per_minute=0.0,
            )
            for _, _, label in BUCKETS
        ],
    )
    if not workspace_ids:
        return zero

    bucket_expr = _bucket_case()
    # Untimed completions (active_seconds = 0) count toward completions and
    # pieces assembled, but their pieces must not deflate pieces/min — the
    # rate is computed over timed completions only.
    stmt = (
        select(
            bucket_expr.label("bucket"),
            func.count().label("completions"),
            func.coalesce(func.sum(Completion.active_seconds), 0).label("seconds"),
            func.coalesce(func.sum(Puzzle.piece_count), 0).label("pieces"),
            func.coalesce(
                func.sum(case((Completion.active_seconds > 0, Puzzle.piece_count), else_=0)),
                0,
            ).label("timed_pieces"),
        )
        .join(CollectionItem, CollectionItem.id == Completion.item_id)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        .where(CollectionItem.workspace_id.in_(workspace_ids))
    )
    if completion_user_id is not None:
        stmt = stmt.where(Completion.user_id == completion_user_id)
    stmt = stmt.group_by(bucket_expr)
    rows = (await session.execute(stmt)).all()

    by_bucket: dict[str, BucketOut] = {}
    total_completions = 0
    total_seconds = 0
    total_pieces = 0
    total_timed_pieces = 0
    for bucket, completions, seconds, pieces, timed_pieces in rows:
        total_completions += completions
        total_seconds += seconds
        total_pieces += pieces
        total_timed_pieces += timed_pieces
        by_bucket[bucket] = BucketOut(
            label=bucket,
            completions=completions,
            total_active_seconds=seconds,
            total_pieces=pieces,
            pieces_per_minute=pieces_per_minute(seconds, timed_pieces),
        )

    # Personal enjoyment rating (v0.16): the scoped member's average over the
    # puzzles they rated in these workspaces. Only computed with an explicit
    # member scope — an unscoped aggregate would silently mix members.
    avg_rating = None
    if completion_user_id is not None:
        rating_stmt = (
            select(func.avg(ItemRating.rating))
            .join(CollectionItem, CollectionItem.id == ItemRating.item_id)
            .where(
                CollectionItem.workspace_id.in_(workspace_ids),
                ItemRating.user_id == completion_user_id,
            )
        )
        rated = (await session.execute(rating_stmt)).scalar()
        avg_rating = round(float(rated), 2) if rated is not None else None

    return StatsSummaryOut(
        completions=total_completions,
        total_active_seconds=total_seconds,
        total_pieces=total_pieces,
        pieces_per_minute=pieces_per_minute(total_seconds, total_timed_pieces),
        avg_rating=avg_rating,
        by_bucket=[
            by_bucket.get(
                label,
                BucketOut(
                    label=label,
                    completions=0,
                    total_active_seconds=0,
                    total_pieces=0,
                    pieces_per_minute=0.0,
                ),
            )
            for _, _, label in BUCKETS
        ],
    )


# ---- Speed puzzling (plan §7) ------------------------------------------------

SPEED_HISTORY_LIMIT = 50

# Modes the speed dashboard can aggregate over. Casual completions are never
# included: the dashboard exists so casual solves cannot skew competitive stats.
SPEED_MODES: tuple[str, ...] = (MODE_SPEED, MODE_COMPETITION)


def parse_speed_modes(modes: str) -> tuple[str, ...]:
    """Parse the ``?modes=`` filter: a comma-separated subset of SPEED_MODES.

    Deduplicates while keeping first-seen order; raises ValueError for an
    empty selection or any mode outside SPEED_MODES so the router can 422.
    """
    selected = tuple(dict.fromkeys(m.strip() for m in modes.split(",") if m.strip()))
    if not selected or any(mode not in SPEED_MODES for mode in selected):
        raise ValueError(f"modes must be a comma-separated subset of: {', '.join(SPEED_MODES)}")
    return selected


class SpeedRow(NamedTuple):
    """One speed completion as plain data (pure functions operate on these)."""

    completion_id: uuid.UUID
    title: str
    piece_count: int
    active_seconds: int
    finished_at: date
    group_size: int
    notes: str | None
    mode: SpeedMode


def speed_records(rows: list[SpeedRow]) -> list[SpeedRecordOut]:
    """Personal best pieces/min per bucket, in BUCKETS order (pure)."""
    best: dict[str, SpeedRecordOut] = {}
    for row in rows:
        rate = pieces_per_minute(row.active_seconds, row.piece_count)
        label = bucket_label(row.piece_count)
        record = SpeedRecordOut(
            label=label,
            completion_id=row.completion_id,
            title=row.title,
            piece_count=row.piece_count,
            active_seconds=row.active_seconds,
            pieces_per_minute=rate,
            finished_at=row.finished_at,
            group_size=row.group_size,
            mode=row.mode,
        )
        current = best.get(label)
        if current is None or record.pieces_per_minute > current.pieces_per_minute:
            best[label] = record
    return [best[label] for _, _, label in BUCKETS if label in best]


def speed_points(rows: list[SpeedRow]) -> list[SpeedPointOut]:
    """Scatter points: one per speed completion (pure)."""
    return [
        SpeedPointOut(
            completion_id=row.completion_id,
            title=row.title,
            piece_count=row.piece_count,
            pieces_per_minute=pieces_per_minute(row.active_seconds, row.piece_count),
            finished_at=row.finished_at,
            mode=row.mode,
        )
        for row in rows
    ]


async def _first_photos(
    session: AsyncSession, completion_ids: list[uuid.UUID]
) -> dict[uuid.UUID, Photo]:
    """First photo per completion (DISTINCT ON), keyed by completion id."""
    if not completion_ids:
        return {}
    stmt = (
        select(Photo)
        .distinct(Photo.completion_id)
        .where(Photo.completion_id.in_(completion_ids))
        .order_by(Photo.completion_id, Photo.created_at, Photo.id)
    )
    return {photo.completion_id: photo for photo in (await session.execute(stmt)).scalars()}


async def speed_summary(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    modes: Sequence[str] = (MODE_SPEED,),
    workspace_ids: list[uuid.UUID] | None = None,
) -> SpeedStatsOut:
    """Speed-dashboard records, scatter points, and recent history.

    Only timed completions in the selected modes (speed and/or competition)
    are included: untimed entries have no rate to compare, and casual solves
    never appear here so they cannot skew competitive stats.

    Household (v0.8.0): only completions attributed to this user. The
    workspace_ids seam exists for the shared-member view, which passes the
    workspaces where the target's share_stats is on.
    """
    if workspace_ids is None:
        workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return SpeedStatsOut(records=[], points=[], history=[])

    stmt = (
        select(
            Completion.id,
            Puzzle.title,
            Puzzle.piece_count,
            Completion.active_seconds,
            Completion.finished_at,
            Completion.group_size,
            Completion.notes,
            Completion.mode,
        )
        .join(CollectionItem, CollectionItem.id == Completion.item_id)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        .where(
            CollectionItem.workspace_id.in_(workspace_ids),
            Completion.user_id == user_id,
            Completion.mode.in_(tuple(modes)),
            Completion.active_seconds > 0,
        )
        .order_by(Completion.finished_at.desc(), Completion.created_at.desc())
    )
    rows = [SpeedRow(*row) for row in (await session.execute(stmt)).all()]

    history_rows = rows[:SPEED_HISTORY_LIMIT]
    photos = await _first_photos(session, [row.completion_id for row in history_rows])
    history = [
        SpeedHistoryOut(
            completion_id=row.completion_id,
            title=row.title,
            piece_count=row.piece_count,
            active_seconds=row.active_seconds,
            pieces_per_minute=pieces_per_minute(row.active_seconds, row.piece_count),
            finished_at=row.finished_at,
            group_size=row.group_size,
            mode=row.mode,
            notes=row.notes,
            thumb_url=photo_out(photos[row.completion_id]).thumb_url
            if row.completion_id in photos
            else None,
        )
        for row in history_rows
    ]

    return SpeedStatsOut(records=speed_records(rows), points=speed_points(rows), history=history)


async def shared_speed_summary(
    session: AsyncSession,
    requester_id: uuid.UUID,
    target_id: uuid.UUID,
    *,
    modes: Sequence[str] = (MODE_SPEED,),
) -> SpeedStatsOut:
    """View another member's speed stats: allowed only where both are members
    and the target's share_stats is on (same rule as shared_summary)."""
    workspace_ids = await workspace_service.shared_stats_workspace_ids(
        session, requester_id, target_id
    )
    if not workspace_ids:
        raise StatsNotShared()
    return await speed_summary(session, target_id, modes=modes, workspace_ids=workspace_ids)
