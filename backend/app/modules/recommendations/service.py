"""Recommendations service: deterministic heuristics + cached LLM narrative.

Module boundary note (same documented exception as stats/completions): this
module reads the collection, catalog, and completions tables join-only; writes
and business rules stay in their owning modules.

All ranking math lives in pure functions (``build_profile``/``rank_candidates``)
so it is unit-testable with deterministic seeds, per the Phase 5 test focus.
The LLM narrative is optional decoration on top: it runs in the worker, cached
in ``recommendation_narrative``, and its absence never degrades the endpoint.
"""

import statistics
import uuid
from collections import Counter
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import and_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import bus
from app.modules.catalog.models import Puzzle
from app.modules.catalog.schemas import PuzzleOut
from app.modules.collection.models import (
    STATUS_UNOPENED,
    STATUS_WISHLIST,
    CollectionItem,
    ItemRating,
)
from app.modules.completions.models import Completion
from app.modules.recommendations.models import RecommendationNarrative
from app.modules.recommendations.providers import NarrativeProvider
from app.modules.recommendations.schemas import (
    NarrativeOut,
    RecommendationOut,
    RecommendationsOut,
)
from app.modules.stats.service import bucket_label
from app.modules.workspace import service as workspace_service

NARRATIVE_TASK = "recommendations.refresh_narrative"

# Weighted signals (pure; the seeded tests pin these down).
W_BRAND = 3.0  # share of your completions with this brand
W_STREAK = 1.0  # your most recent finish was this brand
W_ARTIST = 2.0  # share of your completions with this artist
W_PIECES = 2.0  # closeness of piece count to your median
W_JOY = 1.0  # how highly you rate the candidate brand's puzzles
W_WISHLIST = 0.5  # you explicitly wished for it

HISTORY_CAP = 200  # recent completions feeding the profile
NARRATIVE_CANDIDATES = 5  # items handed to the LLM prompt


@dataclass(frozen=True)
class HistoryRow:
    """One completion, flattened for the profile."""

    brand: str
    artist: str | None
    piece_count: int
    # v0.16: the enjoyment rating the completing member gave this puzzle
    # (None when unrated). Per-member, matched through the completion's user.
    rating: int | None
    finished_at: datetime
    completion_id: uuid.UUID


@dataclass(frozen=True)
class Candidate:
    """A wishlist/unopened item eligible as the next build."""

    item_id: uuid.UUID
    status: str
    puzzle: PuzzleOut
    created_at: datetime


@dataclass(frozen=True)
class TasteProfile:
    brand_counts: Counter[str]
    artist_counts: Counter[str]
    piece_counts: tuple[int, ...]
    # v0.16: brand -> the 1-5 ratings its completed puzzles earned. Feeds the
    # brand-joy signal ("you rate this brand highly") that replaced the old
    # difficulty-closeness signal.
    brand_ratings: dict[str, tuple[int, ...]]
    last_brand: str | None
    completions: int

    @property
    def median_pieces(self) -> int | None:
        if not self.piece_counts:
            return None
        return int(statistics.median(self.piece_counts))

    def brand_joy(self, brand: str) -> float | None:
        """Average rating for a brand once you've rated at least two of its
        puzzles — one rating is an anecdote, two starts being a taste."""
        ratings = self.brand_ratings.get(brand)
        if not ratings or len(ratings) < 2:
            return None
        return sum(ratings) / len(ratings)


@dataclass(frozen=True)
class ScoredCandidate:
    item_id: uuid.UUID
    status: str
    puzzle: PuzzleOut
    score: float
    reason: str


def build_profile(rows: list[HistoryRow]) -> TasteProfile:
    """Fold completion history into a taste profile (pure; rows newest first)."""
    brand_counts: Counter[str] = Counter(row.brand for row in rows)
    artist_counts: Counter[str] = Counter(
        row.artist
        for row in rows
        if row.artist  # skip anonymous artists
    )
    brand_ratings: dict[str, tuple[int, ...]] = {}
    for row in rows:
        if row.rating is not None:
            brand_ratings.setdefault(row.brand, ())
            brand_ratings[row.brand] = (*brand_ratings[row.brand], row.rating)
    return TasteProfile(
        brand_counts=brand_counts,
        artist_counts=artist_counts,
        piece_counts=tuple(row.piece_count for row in rows),
        brand_ratings=brand_ratings,
        last_brand=rows[0].brand if rows else None,
        completions=len(rows),
    )


def _signals(profile: TasteProfile, candidate: Candidate) -> list[tuple[float, str]]:
    """(weight, key) for every signal this candidate triggers, heaviest first."""
    total = max(1, profile.completions)
    brand = candidate.puzzle.brand
    signals: list[tuple[float, str]] = []

    brand_share = profile.brand_counts.get(brand, 0) / total
    if brand_share:
        signals.append((brand_share * W_BRAND, "brand"))
    if profile.last_brand == brand:
        signals.append((W_STREAK, "streak"))

    artist = candidate.puzzle.artist
    if artist:
        artist_share = profile.artist_counts.get(artist, 0) / total
        if artist_share:
            signals.append((artist_share * W_ARTIST, "artist"))

    median = profile.median_pieces
    if median:
        contribution = (
            1.0 - min(1.0, abs(candidate.puzzle.piece_count - median) / median)
        ) * W_PIECES
        if contribution > 0:
            signals.append((contribution, "pieces"))

    # Brand-joy (v0.16): a brand whose puzzles you consistently rate above
    # the midpoint gets a proportional boost (3.5 -> 0.25, 5.0 -> 1.0).
    brand_joy = profile.brand_joy(brand)
    if brand_joy is not None and brand_joy > 3.0:
        contribution = (brand_joy - 3.0) / 2.0 * W_JOY
        if contribution > 0:
            signals.append((contribution, "joy"))

    if candidate.status == STATUS_WISHLIST:
        signals.append((W_WISHLIST, "wishlist"))

    signals.sort(key=lambda pair: pair[0], reverse=True)
    return signals


def _reason(profile: TasteProfile, candidate: Candidate, signals: list[tuple[float, str]]) -> str:
    if not signals:
        return "A fresh change of pace for you"
    lines: list[str] = []
    for _weight, key in signals[:2]:
        brand = candidate.puzzle.brand
        if key == "streak":
            lines.append(f"you're on a {brand} streak")
        elif key == "brand":
            count = profile.brand_counts.get(brand, 0)
            lines.append(f"you've finished {count} {brand} puzzles")
        elif key == "artist" and candidate.puzzle.artist:
            lines.append(f"you've enjoyed {candidate.puzzle.artist} puzzles before")
        elif key == "pieces" and profile.median_pieces:
            lines.append(f"it matches your usual {bucket_label(profile.median_pieces)} range")
        elif key == "joy":
            lines.append(f"you rate {brand} puzzles highly")
        elif key == "wishlist":
            lines.append("it's already on your wishlist")
    text = "; ".join(lines)
    return text[0].upper() + text[1:] if text else "A fresh change of pace for you"


def rank_candidates(
    profile: TasteProfile, candidates: list[Candidate], limit: int
) -> list[ScoredCandidate]:
    """Score and rank candidates (pure; deterministic for equal scores)."""
    scored: list[tuple[float, datetime, uuid.UUID, ScoredCandidate]] = []
    for candidate in candidates:
        signals = _signals(profile, candidate)
        score = round(sum(weight for weight, _key in signals), 2)
        scored.append(
            (
                score,
                candidate.created_at,
                candidate.item_id,
                ScoredCandidate(
                    item_id=candidate.item_id,
                    status=candidate.status,
                    puzzle=candidate.puzzle,
                    score=score,
                    reason=_reason(profile, candidate, signals),
                ),
            )
        )
    # Deterministic even for ties: higher score, then older item, then id.
    scored.sort(key=lambda row: (-row[0], row[1], row[2]))
    return [row[3] for row in scored[:limit]]


async def _history_rows(session: AsyncSession, workspace_ids: list[uuid.UUID]) -> list[HistoryRow]:
    stmt = (
        select(
            Puzzle.brand,
            Puzzle.artist,
            Puzzle.piece_count,
            ItemRating.rating,
            Completion.finished_at,
            Completion.id,
        )
        .join(CollectionItem, CollectionItem.id == Completion.item_id)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        # The rating belongs to whoever finished the puzzle — per-member rows
        # joined through the completion's own user.
        .outerjoin(
            ItemRating,
            and_(
                ItemRating.item_id == Completion.item_id,
                ItemRating.user_id == Completion.user_id,
            ),
        )
        .where(CollectionItem.workspace_id.in_(workspace_ids))
        .order_by(Completion.finished_at.desc(), Completion.id.desc())
        .limit(HISTORY_CAP)
    )
    return [
        HistoryRow(
            brand=brand,
            artist=artist,
            piece_count=piece_count,
            rating=rating,
            finished_at=finished_at,
            completion_id=completion_id,
        )
        for brand, artist, piece_count, rating, finished_at, completion_id in (
            await session.execute(stmt)
        ).all()
    ]


async def _candidates(session: AsyncSession, workspace_ids: list[uuid.UUID]) -> list[Candidate]:
    """Items eligible as the next build: wishlist + unopened (plan §12)."""
    stmt = (
        select(CollectionItem, Puzzle)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        .where(
            CollectionItem.workspace_id.in_(workspace_ids),
            CollectionItem.status.in_((STATUS_WISHLIST, STATUS_UNOPENED)),
        )
        .order_by(CollectionItem.created_at.asc(), CollectionItem.id.asc())
    )
    return [
        Candidate(
            item_id=item.id,
            status=item.status,
            puzzle=PuzzleOut.model_validate(puzzle),
            created_at=item.created_at,
        )
        for item, puzzle in (await session.execute(stmt)).all()
    ]


async def recommendations(
    session: AsyncSession, user_id: uuid.UUID, *, limit: int
) -> RecommendationsOut:
    """Ranked ideas for the user's workspaces + the cached narrative, if any."""
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return RecommendationsOut(items=[], narrative=None)
    profile = build_profile(await _history_rows(session, workspace_ids))
    candidates = await _candidates(session, workspace_ids)
    scored = rank_candidates(profile, candidates, limit)
    return RecommendationsOut(
        items=[
            RecommendationOut(
                item_id=row.item_id,
                status=row.status,
                puzzle=row.puzzle,
                score=row.score,
                reason=row.reason,
            )
            for row in scored
        ],
        narrative=await narrative_for(session, user_id),
    )


async def narrative_for(session: AsyncSession, user_id: uuid.UUID) -> NarrativeOut | None:
    row = (
        await session.execute(
            select(RecommendationNarrative).where(RecommendationNarrative.user_id == user_id)
        )
    ).scalar_one_or_none()
    return NarrativeOut.model_validate(row) if row else None


async def refresh_narrative(
    session: AsyncSession, user_id: uuid.UUID, provider: NarrativeProvider
) -> None:
    """Generate + upsert the user's narrative (worker task; best-effort)."""
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return
    profile = build_profile(await _history_rows(session, workspace_ids))
    scored = rank_candidates(
        profile, await _candidates(session, workspace_ids), NARRATIVE_CANDIDATES
    )
    if not scored:
        return

    top_brands = ", ".join(
        f"{brand} ({count})" for brand, count in profile.brand_counts.most_common(3)
    )
    usual = (
        f"{bucket_label(profile.median_pieces)} pieces" if profile.median_pieces else "varied sizes"
    )
    lines = "\n".join(
        f"- {row.puzzle.title} by {row.puzzle.brand}, {row.puzzle.piece_count} pieces"
        f" ({row.status}): {row.reason}"
        for row in scored
    )
    system = (
        "You are a friendly jigsaw puzzle coach. Write short, warm, concrete "
        "suggestions. Plain text only: no markdown, no emoji."
    )
    prompt = (
        f"Puzzler's recent history: {profile.completions} completions. "
        f"Top brands: {top_brands or 'none yet'}. Usual size: {usual}.\n\n"
        f"Ideas ranked for what to build next:\n{lines}\n\n"
        "Write 2-3 sentences encouraging them to start one of these, "
        "naming your top pick and why."
    )
    text = await provider.generate(system, prompt)

    row = (
        await session.execute(
            select(RecommendationNarrative).where(RecommendationNarrative.user_id == user_id)
        )
    ).scalar_one_or_none()
    now = datetime.now(UTC)
    if row is None:
        row = RecommendationNarrative(user_id=user_id, text=text, model=provider.model)
        session.add(row)
    row.text = text
    row.model = provider.model
    row.computed_at = now
    await session.commit()


async def handle_completion_logged(payload: dict[str, Any]) -> None:
    """Event hook (plan §3): a fresh completion changes the story worth telling.

    Defers the worker task by name; the API stays fast and the narrative is
    optional, so deferral failures are logged inside ``defer`` and swallowed.
    """
    from app.core.tasks import defer

    user_id = payload.get("user_id")
    if user_id:
        await defer(NARRATIVE_TASK, user_id=str(user_id))


bus.subscribe("completion.logged", handle_completion_logged)
