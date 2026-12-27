"""Completions service: logging solves against collection items.

Scoping rule (build plan §5): completions are visible only through their
item's workspace. Module boundary note: like the stats module, this module
reads the collection and catalog modules' tables (join conditions for
scoping and piece counts); writes and business rules stay in their owning
modules, reached through their service interfaces.
"""

from __future__ import annotations

import uuid
from datetime import date
from typing import TYPE_CHECKING

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import bus
from app.modules.catalog.models import Puzzle
from app.modules.collection.models import (
    STATUS_TRADED_AWAY,
    STATUS_WISHLIST,
    CollectionItem,
)
from app.modules.completions.models import Completion, Photo
from app.modules.completions.schemas import CompletionCreate

if TYPE_CHECKING:
    from app.modules.completions.schemas import MemberCompletionOut, PhotoOut
from app.modules.workspace import service as workspace_service

NOT_COMPLETABLE_STATUSES = frozenset({STATUS_WISHLIST, STATUS_TRADED_AWAY})


class CompletionNotFound(Exception):
    """The completion does not exist or is not in any of the user's workspaces."""


class ItemNotCompletable(Exception):
    """The item's status cannot have completions (wishlist, traded away)."""


def pieces_per_minute(active_seconds: int, piece_count: int) -> float:
    """Normalized speed: pieces per minute of active solve time.

    Zero seconds (an untimed entry) or zero pieces yields 0.0 rather than
    a division error.
    """
    if active_seconds <= 0 or piece_count <= 0:
        return 0.0
    return round(piece_count / (active_seconds / 60.0), 2)


async def log_completion(
    session: AsyncSession, user_id: uuid.UUID, data: CompletionCreate
) -> tuple[Completion, int]:
    """Log a completion on a scoped item; returns (completion, piece_count).

    Publishes ``completion.logged`` on the in-process event bus after commit —
    the extension point for the future recommendations module (build plan §3).
    """
    from app.modules.collection import service as collection_service

    info = await collection_service.get_item_info(session, data.item_id, user_id)
    if info is None:
        raise CompletionNotFound()
    if info.status in NOT_COMPLETABLE_STATUSES:
        raise ItemNotCompletable()

    completion = Completion(
        item_id=data.item_id,
        user_id=user_id,
        finished_at=data.finished_at,
        active_seconds=data.active_seconds,
        mode=data.mode,
        group_size=data.group_size,
        notes=data.notes,
    )
    session.add(completion)
    # v0.17: a logged completion means the puzzle was finished — the item's
    # status follows (unopened/in_progress/lent_out all become completed).
    # v0.24: the completion's date also feeds the permanent record.
    await collection_service.mark_completed(session, data.item_id, finished_at=data.finished_at)
    # Optional rating (v0.16): stored as the member's personal rating for the
    # puzzle, upserted through the collection module's interface.
    if data.rating is not None:
        await collection_service.set_rating(session, user_id, data.item_id, data.rating)
    await session.commit()

    await bus.publish(
        "completion.logged",
        {
            "completion_id": str(completion.id),
            "item_id": str(data.item_id),
            "workspace_id": str(info.workspace_id),
            "user_id": str(user_id),
            "piece_count": info.piece_count,
            "active_seconds": data.active_seconds,
            "mode": data.mode,
        },
    )
    return completion, info.piece_count


async def list_completions(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    item_id: uuid.UUID | None = None,
) -> list[tuple[Completion, Puzzle, str]]:
    """Completions visible to the user, newest first, with puzzles and the
    completing member's label.

    Household visibility (v0.8.0): the user's own completions, plus other
    members' completions in shared workspaces where that member's
    ``share_stats`` is on. Times stay private unless shared; the household
    indicator (below) is the always-visible, dates-only view.
    """
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return []
    visible_user_ids = [user_id] + await workspace_service.shared_stats_user_ids(session, user_id)
    from app.modules.auth.models import User

    stmt = (
        select(Completion, Puzzle, User)
        .join(CollectionItem, CollectionItem.id == Completion.item_id)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        .join(User, User.id == Completion.user_id)
        .where(
            CollectionItem.workspace_id.in_(workspace_ids),
            Completion.user_id.in_(visible_user_ids),
        )
    )
    if item_id is not None:
        stmt = stmt.where(Completion.item_id == item_id)
    stmt = stmt.order_by(Completion.finished_at.desc(), Completion.created_at.desc())
    rows = (await session.execute(stmt)).all()
    return [(row[0], row[1], workspace_service.member_label(row[2])) for row in rows]


async def delete_completion(
    session: AsyncSession, completion_id: uuid.UUID, user_id: uuid.UUID
) -> None:
    """Delete a completion. Author-only (v0.8.0): a household member cannot
    delete another member's completion even in a shared workspace."""
    completion = await session.get(Completion, completion_id)
    if completion is None or completion.user_id != user_id:
        raise CompletionNotFound()
    from app.modules.collection import service as collection_service

    info = await collection_service.get_item_info(session, completion.item_id, user_id)
    if info is None:
        raise CompletionNotFound()
    await session.delete(completion)
    await session.commit()


async def count_by_item(session: AsyncSession, item_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """Completion counts per item id, for cards and exports."""
    if not item_ids:
        return {}
    stmt = (
        select(Completion.item_id, func.count())
        .where(Completion.item_id.in_(item_ids))
        .group_by(Completion.item_id)
    )
    return {item_id: count for item_id, count in (await session.execute(stmt)).all()}


# ---- Household indicator (v0.8.0) --------------------------------------------


async def household_summaries(
    session: AsyncSession, item_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[MemberCompletionOut]]:
    """Per item: who among the item's *current* workspace members has
    completed it, and when (their latest date). Dates only — active seconds
    are deliberately absent; this is the always-visible view that answers
    "have one or both of us finished this?" without leaking anyone's times
    (times ride the share_stats opt-in instead).

    Sources, merged per member:
    - their own completion rows (any group size), and
    - the household group rule: a completion with group_size >= 2 counts for
      every current member of the item's workspace (done together = both
      completed). In a true solo workspace the member set is just the
      owner, so behavior is unchanged.

    Ex-members never appear (their rows keep attribution, but they are not
    current members); the viewer is a member by construction (items are
    workspace-scoped upstream).
    """
    from app.modules.completions.schemas import MemberCompletionOut

    if not item_ids:
        return {}

    items = (
        (await session.execute(select(CollectionItem).where(CollectionItem.id.in_(item_ids))))
        .scalars()
        .all()
    )
    workspace_ids = list({item.workspace_id for item in items})
    members_by_workspace: dict[uuid.UUID, list[uuid.UUID]] = {}
    for workspace_id in workspace_ids:
        members_by_workspace[workspace_id] = [
            membership.user_id
            for membership, _user in await workspace_service.list_members(session, workspace_id)
        ]

    direct: dict[tuple[uuid.UUID, uuid.UUID], tuple[date, int]] = {}
    direct_stmt = (
        select(
            Completion.item_id,
            Completion.user_id,
            func.max(Completion.finished_at),
            func.count(),
        )
        .where(Completion.item_id.in_(item_ids))
        .group_by(Completion.item_id, Completion.user_id)
    )
    for item_id, author, last_date, count in (await session.execute(direct_stmt)).all():
        direct[(item_id, author)] = (last_date, count)

    # Group completions (done together): one row per item, latest group date.
    group_last: dict[uuid.UUID, date] = {}
    group_stmt = (
        select(Completion.item_id, func.max(Completion.finished_at))
        .where(Completion.item_id.in_(item_ids), Completion.group_size >= 2)
        .group_by(Completion.item_id)
    )
    for item_id, last_date in (await session.execute(group_stmt)).all():
        group_last[item_id] = last_date

    # Display names and check colors for every involved member, in one query.
    involved = {author for (_item, author) in direct} | {
        member for members in members_by_workspace.values() for member in members
    }
    labels: dict[uuid.UUID, str] = {}
    colors: dict[uuid.UUID, str | None] = {}
    if involved:
        from app.modules.auth.models import User

        for user in (
            (await session.execute(select(User).where(User.id.in_(involved)))).scalars().all()
        ):
            labels[user.id] = workspace_service.member_label(user)
            colors[user.id] = user.color

    result: dict[uuid.UUID, list[MemberCompletionOut]] = {}
    for item in items:
        entries: list[MemberCompletionOut] = []
        for member_id in members_by_workspace.get(item.workspace_id, []):
            own = direct.get((item.id, member_id))
            group_date = group_last.get(item.id)
            if own is None and group_date is None:
                continue
            dates = [d for d in (own[0] if own is not None else None, group_date) if d]
            entries.append(
                MemberCompletionOut(
                    user_id=member_id,
                    display_name=labels.get(member_id, "Member"),
                    last_finished_at=max(dates),
                    completions_count=own[1] if own is not None else 0,
                    color=colors.get(member_id),
                )
            )
        entries.sort(key=lambda entry: entry.display_name.lower())
        result[item.id] = entries
    return result


# ---- Photos (build plan §8) -------------------------------------------------

PROCESS_TASK = "completions.process_photo"

# Worker-generated derivative variants of the stored original.
VARIANT_ORIGINAL = "original"
VARIANT_WEB = "web"  # long edge <= 2048px (plan §13 upload cap's display size)
VARIANT_THUMB = "thumb"  # long edge <= 400px, gallery grids
VARIANT_SUFFIXES = {VARIANT_WEB: ".web", VARIANT_THUMB: ".thumb"}
MEDIA_BASE_PATH = "/api/v1/media/photos"


class PhotoTooLarge(Exception):
    """Upload exceeds MEDIA_MAX_UPLOAD_BYTES (client-side resize should prevent it)."""


class PhotoInvalid(Exception):
    """The upload is not a decodable image."""


def variant_object_key(photo: Photo, variant: str) -> str:
    if variant in (VARIANT_ORIGINAL, ""):
        return photo.object_key
    return photo.object_key + VARIANT_SUFFIXES[variant]


async def _visible_completion(
    session: AsyncSession, user_id: uuid.UUID, completion_id: uuid.UUID
) -> Completion:
    """A completion the user may see: their own, or (v0.8.0) another member's
    in a shared workspace where that member has share_stats on. The item must
    be in one of the user's workspaces either way."""
    from app.modules.collection import service as collection_service

    completion = await session.get(Completion, completion_id)
    if completion is not None:
        info = await collection_service.get_item_info(session, completion.item_id, user_id)
    else:
        info = None
    if completion is None or info is None:
        raise CompletionNotFound()
    if completion.user_id == user_id:
        return completion
    if completion.user_id in await workspace_service.shared_stats_user_ids(session, user_id):
        return completion
    raise CompletionNotFound()


async def _owned_completion(
    session: AsyncSession, user_id: uuid.UUID, completion_id: uuid.UUID
) -> Completion:
    """A completion the user may mutate: their own (author-only, v0.8.0)."""
    completion = await session.get(Completion, completion_id)
    if completion is None or completion.user_id != user_id:
        raise CompletionNotFound()
    from app.modules.collection import service as collection_service

    info = await collection_service.get_item_info(session, completion.item_id, user_id)
    if info is None:
        raise CompletionNotFound()
    return completion


async def ingest_photo(
    session: AsyncSession,
    user_id: uuid.UUID,
    completion_id: uuid.UUID,
    data: bytes,
) -> Photo:
    """Store one upload against a scoped completion (plan §8).

    Ingest normalizes to JPEG: re-encoding strips EXIF/GPS (privacy) and
    exif_transpose first bakes orientation in (keep orientation). The worker
    later generates web/thumb derivatives; the original always serves.
    """
    from io import BytesIO

    from PIL import Image, ImageOps, UnidentifiedImageError

    from app.core.config import get_settings
    from app.core.storage import get_storage
    from app.core.tasks import defer

    if len(data) > get_settings().media_max_upload_bytes:
        raise PhotoTooLarge()
    await _owned_completion(session, user_id, completion_id)

    try:
        image: Image.Image = Image.open(BytesIO(data))
        image.load()
    except (UnidentifiedImageError, OSError):
        raise PhotoInvalid() from None
    image = ImageOps.exif_transpose(image)
    if image.mode != "RGB":
        image = image.convert("RGB")
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=90)

    photo = Photo(
        completion_id=completion_id,
        object_key=f"photos/{uuid.uuid4()}",
        content_type="image/jpeg",
        size=buffer.getbuffer().nbytes,
        width=image.width,
        height=image.height,
    )
    await get_storage().put(photo.object_key, buffer.getvalue(), "image/jpeg")
    session.add(photo)
    await session.commit()
    await defer(PROCESS_TASK, photo_id=str(photo.id))
    return photo


async def list_photos(
    session: AsyncSession, user_id: uuid.UUID, completion_id: uuid.UUID
) -> list[Photo]:
    await _visible_completion(session, user_id, completion_id)
    stmt = (
        select(Photo)
        .where(Photo.completion_id == completion_id)
        .order_by(Photo.created_at.asc(), Photo.id.asc())
    )
    return list((await session.execute(stmt)).scalars())


async def get_photo(session: AsyncSession, photo_id: uuid.UUID) -> Photo | None:
    return await session.get(Photo, photo_id)


async def read_photo_variant(photo: Photo, variant: str) -> bytes | None:
    """Bytes for a variant, falling back to the original if the worker has
    not produced derivatives yet (originals always exist at ingest)."""
    from app.core.storage import StorageNotFound, get_storage

    storage = get_storage()
    try:
        return await storage.get(variant_object_key(photo, variant))
    except StorageNotFound:
        if variant == VARIANT_ORIGINAL:
            return None
        try:
            return await storage.get(photo.object_key)
        except StorageNotFound:
            return None


async def process_photo(photo_id: uuid.UUID) -> None:
    """Worker job: generate web + thumb derivatives of an ingested photo.

    Idempotent: re-running overwrites the derivative keys.
    """
    from io import BytesIO

    from PIL import Image

    from app.core.db import get_session_factory
    from app.core.storage import get_storage

    async with get_session_factory()() as session:
        photo = await session.get(Photo, photo_id)
        if photo is None:
            return  # deleted between defer and run; nothing to do
        original = await read_photo_variant(photo, VARIANT_ORIGINAL)
        if original is None:
            return
        image = Image.open(BytesIO(original))
        for variant, max_edge in ((VARIANT_WEB, 2048), (VARIANT_THUMB, 400)):
            derivative = image.copy()
            derivative.thumbnail((max_edge, max_edge))  # aspect-preserving, never upscales
            buffer = BytesIO()
            derivative.save(buffer, format="JPEG", quality=85)
            await get_storage().put(
                variant_object_key(photo, variant), buffer.getvalue(), "image/jpeg"
            )


def photo_out(photo: Photo) -> PhotoOut:
    """PhotoOut with signed media URLs (img tags cannot carry bearer tokens)."""
    from app.core.media_tokens import sign_photo_url
    from app.modules.completions.schemas import PhotoOut

    base = f"{MEDIA_BASE_PATH}/{photo.id}"
    return PhotoOut(
        id=photo.id,
        completion_id=photo.completion_id,
        width=photo.width,
        height=photo.height,
        created_at=photo.created_at,
        url=sign_photo_url(str(photo.id), variant=VARIANT_ORIGINAL, base_path=base),
        web_url=sign_photo_url(str(photo.id), variant=VARIANT_WEB, base_path=base),
        thumb_url=sign_photo_url(str(photo.id), variant=VARIANT_THUMB, base_path=base),
    )
