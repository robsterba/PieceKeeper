"""Catalog service: the global puzzle catalog and its dedupe rules.

The catalog is shared across all workspaces; entries are deduplicated so one
puzzle has one catalog row regardless of who scans or types it in.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Literal, NamedTuple

from sqlalchemy import and_, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalog.models import BarcodeLookup, CatalogFlag, Puzzle
from app.modules.catalog.providers import LookupProvider
from app.modules.workspace import service as workspace_service

# Task names deferred to the worker (see catalog.tasks).
ENRICH_TASK = "catalog.enrich_barcode"

# A verified catalog row is authoritative; an unverified community entry is a
# strong hint the user should confirm on the add form (plan §6: confidence).
CATALOG_CONFIDENCE = 1.0
COMMUNITY_CONFIDENCE = 0.6


class PackBarcodeConflict(Exception):
    """The barcode belongs to a multi-puzzle pack (v0.23): a plain
    single-puzzle add must not silently attach to one member."""

    def __init__(self, pack_size: int):
        super().__init__(
            f"PACK_BARCODE: this barcode belongs to a {pack_size}-puzzle pack; "
            "add it as a pack or give the row pack columns"
        )
        self.pack_size = pack_size


class CatalogConflict(Exception):
    """The barcode is already catalogued with contents that do not match."""


def normalize_barcode(barcode: str) -> str:
    return barcode.strip()


def _normalize_text(value: str) -> str:
    return " ".join(value.split()).strip()


def normalize_image_url(url: str | None) -> str | None:
    """Stored image URLs render on the SPA, which is HTTPS in production:
    browsers refuse plain-http images as mixed content, so the scheme is
    upgraded (store CDNs serve TLS). Relative and https URLs pass through.
    """
    if not url:
        return None
    cleaned = url.strip()
    if cleaned.startswith("http://"):
        cleaned = "https://" + cleaned[len("http://") :]
    return cleaned or None


async def find_puzzle(
    session: AsyncSession, *, brand: str, title: str, piece_count: int
) -> Puzzle | None:
    """Read-only catalog match by (brand, title, piece_count) — the dedupe
    key find_or_create_puzzle applies without a barcode. The MySpeedPuzzling
    import preview uses it to say what a result will attach to without
    writing anything."""
    stmt = (
        select(Puzzle)
        .where(
            Puzzle.brand == _normalize_text(brand),
            Puzzle.title == _normalize_text(title),
            Puzzle.piece_count == piece_count,
        )
        .limit(1)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def find_or_create_puzzle(
    session: AsyncSession,
    *,
    brand: str,
    title: str,
    piece_count: int,
    source: str = "user",
    barcode: str | None = None,
    artist: str | None = None,
    dimensions: str | None = None,
    image_url: str | None = None,
    contributing_workspace_id: uuid.UUID | None = None,
    pack_index: int | None = None,
    pack_size: int | None = None,
    pack_label: str | None = None,
) -> tuple[Puzzle, bool]:
    """Find an existing catalog entry or create one. Returns (puzzle, created).

    Dedupe rules (build plan §4, tests focus "dedupe rules"):
    - a barcode always matches exactly (normalized); the first entry wins and
      new details are NOT overwritten (community verification is Phase 4)
    - without a barcode, (brand, title, piece_count) identifies the puzzle
    - pack members (v0.23) share a barcode but not a row: the member at
      pack_index is reused, and a barcode that is a pack can never collapse
      a plain single onto it (PackBarcodeConflict) — nor can a pack member
      take over a single's barcode (CatalogConflict)
    """
    brand = _normalize_text(brand)
    title = _normalize_text(title)
    artist = _normalize_text(artist) if artist else None
    barcode = normalize_barcode(barcode) if barcode else None
    pack_label = _normalize_text(pack_label) if pack_label else None

    stmt = select(Puzzle)
    if barcode:
        rows = (
            (
                await session.execute(
                    stmt.where(Puzzle.barcode == barcode).order_by(Puzzle.pack_index)
                )
            )
            .scalars()
            .all()
        )
        singles = [row for row in rows if row.pack_index is None]
        members = [row for row in rows if row.pack_index is not None]
        if pack_index is None:
            if singles:
                return singles[0], False
            if members:
                raise PackBarcodeConflict(members[0].pack_size or len(members))
        else:
            if singles:
                raise CatalogConflict(
                    "BARCODE_TAKEN_SINGLE: this barcode is already catalogued as a single puzzle"
                )
            for member in members:
                if member.pack_index == pack_index:
                    return member, False
            if members and (members[0].pack_size or len(members)) != pack_size:
                raise CatalogConflict(
                    f"PACK_CONTENTS_MISMATCH: this barcode is catalogued as a "
                    f"{members[0].pack_size or len(members)}-puzzle pack; got pack_size={pack_size}"
                )
    else:
        existing = await find_puzzle(session, brand=brand, title=title, piece_count=piece_count)
        # Identity dedupe spans singles only: a pack member that happens to
        # share (brand, title, piece_count) with a lone puzzle stays its own
        # row, and vice versa.
        if existing is not None and existing.pack_index is None:
            return existing, False

    puzzle = Puzzle(
        barcode=barcode,
        brand=brand,
        title=title,
        piece_count=piece_count,
        pack_index=pack_index,
        pack_size=pack_size,
        pack_label=pack_label,
        artist=artist,
        dimensions=dimensions.strip() if dimensions else None,
        image_url=normalize_image_url(image_url),
        source=source,
        verified=False,
        workspace_id=contributing_workspace_id,
    )
    session.add(puzzle)
    try:
        await session.flush()
    except IntegrityError:
        # Lost a concurrent insert race on the barcode uniqueness (first
        # entry wins): roll back and return the existing row.
        await session.rollback()
        refetch = select(Puzzle).where(Puzzle.barcode == barcode)
        if pack_index is not None:
            refetch = refetch.where(Puzzle.pack_index == pack_index)
        else:
            refetch = refetch.where(Puzzle.pack_index.is_(None))
        existing = (await session.execute(refetch.limit(1))).scalar_one_or_none()
        if existing is not None:
            return existing, False
        raise
    return puzzle, True


async def get_puzzle(session: AsyncSession, puzzle_id: uuid.UUID) -> Puzzle | None:
    return await session.get(Puzzle, puzzle_id)


@dataclass(frozen=True)
class LookupOutcome:
    """What the synchronous scan pipeline resolved, plus the barcode to enrich."""

    barcode: str
    puzzle: Puzzle | None
    source: Literal["catalog", "community", "provider"] | None
    confidence: float
    # A miss that configured providers have not been asked about yet: the
    # router defers ENRICH_TASK so a later scan may find it (plan §6).
    should_enrich: bool


async def lookup_barcode(session: AsyncSession, barcode: str) -> LookupOutcome:
    """Synchronous scan pipeline: local catalog -> community entries (plan §6).

    Providers are never called inline (the API stays fast); a miss with
    providers configured asks the worker to enrich, and the barcode_lookups
    cache keeps that from repeating.
    """
    from app.modules.catalog.providers import configured_providers

    normalized = normalize_barcode(barcode)
    puzzle = (
        await session.execute(select(Puzzle).where(Puzzle.barcode == normalized).limit(1))
    ).scalar_one_or_none()
    if puzzle is not None:
        if puzzle.verified:
            source: Literal["catalog", "community", "provider"] = "catalog"
        elif puzzle.source == "provider":
            source = "provider"
        else:
            source = "community"
        confidence = CATALOG_CONFIDENCE if puzzle.verified else COMMUNITY_CONFIDENCE
        return LookupOutcome(normalized, puzzle, source, confidence, should_enrich=False)

    cached = await session.get(BarcodeLookup, normalized)
    should_enrich = cached is None and bool(configured_providers())
    return LookupOutcome(normalized, None, None, 0.0, should_enrich=should_enrich)


async def enrich_barcode(
    session: AsyncSession, barcode: str, providers: list[LookupProvider]
) -> None:
    """Worker side of the pipeline (plan §6): ask each provider in priority
    order; on the first hit add an unverified catalog entry (source="provider")
    so the next scan resolves locally. Cache misses to avoid repeat calls.
    """
    normalized = normalize_barcode(barcode)
    if await session.get(BarcodeLookup, normalized) is not None:
        return  # another worker already ran for this barcode

    for provider in providers:
        try:
            match = await provider.lookup(normalized)
        except Exception:  # a flaky provider must not break the pipeline
            continue
        if match is not None:
            await find_or_create_puzzle(
                session,
                brand=match.brand,
                title=match.title,
                piece_count=match.piece_count,
                source="provider",
                barcode=normalized,
                artist=match.artist,
                dimensions=match.dimensions,
                image_url=match.image_url,
            )
            await _cache_lookup(session, normalized, provider.name, found=True)
            return
    await _cache_lookup(
        session, normalized, providers[-1].name if providers else "none", found=False
    )


async def _cache_lookup(session: AsyncSession, barcode: str, provider: str, *, found: bool) -> None:
    session.add(BarcodeLookup(barcode=barcode, provider=provider, found=found))
    try:
        await session.commit()
    except IntegrityError:
        # Lost a concurrent enrich race for the same barcode: keep theirs.
        await session.rollback()


# ---- Phase 4: community verification, moderation, dedupe (plan §12) ----------


class CatalogStateError(Exception):
    """A transition the current state does not allow (maps to 409)."""


class ContributionRightsError(Exception):
    """The caller may not perform this action on this entry (maps to 403)."""


class DuplicateFlagError(Exception):
    """The user already flagged this puzzle (maps to 409)."""


class MergeTargetError(Exception):
    """The merge request itself is invalid (maps to 400)."""


class DuplicateGroup(NamedTuple):
    """Puzzles that are probably the same physical puzzle (merge candidates)."""

    brand: str
    title: str
    piece_count: int
    puzzles: list[Puzzle]


async def _is_contributor(session: AsyncSession, puzzle: Puzzle, user_id: uuid.UUID) -> bool:
    """True if the user belongs to the workspace that contributed the entry.

    Provider entries (workspace_id NULL) have no contributor, so anyone may
    confirm them.
    """
    if puzzle.workspace_id is None:
        return False
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    return puzzle.workspace_id in workspace_ids


async def confirm_puzzle(
    session: AsyncSession, puzzle: Puzzle, user_id: uuid.UUID, is_superuser: bool = False
) -> Puzzle:
    """Scan-to-confirm (plan §6 step 6): a second puzzler with the box in hand
    verifies a community entry. A workspace never verifies its own
    contribution, and a verified entry is immutable (flag it instead).
    Superusers may verify any entry — the admin's word counts as
    verification from the item page (v0.9.2).
    """
    if puzzle.verified:
        raise CatalogStateError("Puzzle is already verified")
    if not is_superuser and await _is_contributor(session, puzzle, user_id):
        raise ContributionRightsError(
            "You cannot verify your own contribution; another puzzler must confirm it"
        )
    puzzle.verified = True
    puzzle.verified_at = datetime.now(UTC)
    puzzle.verified_by_user_id = user_id
    session.add(puzzle)
    await session.commit()
    await session.refresh(puzzle)
    return puzzle


async def correct_puzzle(
    session: AsyncSession,
    puzzle: Puzzle,
    user_id: uuid.UUID,
    fields: dict[str, object],
    *,
    as_superuser: bool = False,
) -> Puzzle:
    """Correct a catalog entry's details (plan §12 verification flow).

    The contributor may fix their own entry (it stays unverified — self-edits
    never verify). Anyone else's correction counts as a confirmation: they
    have the box in hand, so the corrected entry becomes verified.

    Catalog management (v0.2.0): a superuser may also edit a *verified*
    entry. The fix is trusted, so the entry stays verified — its
    verified_at/by provenance describe the original scan confirmation, not
    the management edit.
    """
    if puzzle.verified and not as_superuser:
        raise CatalogStateError("Puzzle is already verified; flag it for moderation instead")
    if "brand" in fields and fields["brand"] is not None:
        puzzle.brand = _normalize_text(str(fields["brand"]))
    if "title" in fields and fields["title"] is not None:
        puzzle.title = _normalize_text(str(fields["title"]))
    if "piece_count" in fields and fields["piece_count"] is not None:
        puzzle.piece_count = int(fields["piece_count"])  # type: ignore[call-overload]
    if "artist" in fields:
        puzzle.artist = _normalize_text(str(fields["artist"])) if fields["artist"] else None
    if "dimensions" in fields:
        puzzle.dimensions = str(fields["dimensions"]).strip() if fields["dimensions"] else None
    if "image_url" in fields:
        puzzle.image_url = normalize_image_url(str(fields["image_url"]))

    if puzzle.verified or await _is_contributor(session, puzzle, user_id):
        # Verified here means a superuser management edit: commit the fix
        # as-is. Contributor self-edits keep the entry unverified.
        session.add(puzzle)
        await session.commit()
        await session.refresh(puzzle)
        return puzzle
    return await confirm_puzzle(session, puzzle, user_id)


async def flag_puzzle(
    session: AsyncSession, puzzle: Puzzle, user_id: uuid.UUID, reason: str
) -> CatalogFlag:
    """Flag a catalog entry for moderation (verified entries are immutable, so
    wrong data is reported, not edited). One open flag per user per puzzle."""
    flag = CatalogFlag(puzzle_id=puzzle.id, user_id=user_id, reason=reason.strip())
    session.add(flag)
    try:
        await session.commit()
    except IntegrityError:
        await session.rollback()
        raise DuplicateFlagError("You already flagged this puzzle") from None
    await session.refresh(flag)
    return flag


async def list_flags(session: AsyncSession) -> list[tuple[CatalogFlag, Puzzle]]:
    """All open flags with their puzzles, oldest first (superuser triage)."""
    stmt = (
        select(CatalogFlag, Puzzle)
        .join(Puzzle, Puzzle.id == CatalogFlag.puzzle_id)
        .order_by(CatalogFlag.created_at.asc())
    )
    return [(flag, puzzle) for flag, puzzle in (await session.execute(stmt)).all()]


async def dismiss_flag(session: AsyncSession, flag_id: uuid.UUID) -> bool:
    """Dismiss a moderation flag (superuser). False if it no longer exists."""
    flag = await session.get(CatalogFlag, flag_id)
    if flag is None:
        return False
    await session.delete(flag)
    await session.commit()
    return True


async def duplicate_groups(session: AsyncSession) -> list[DuplicateGroup]:
    """Merge candidates: puzzles sharing (brand, title, piece_count) case-
    insensitively (plan §12 dedupe tooling). Barcodes cannot duplicate (the
    unique partial index dedupes at rest), so text matches are the signal."""
    brand_l = func.lower(Puzzle.brand).label("brand_l")
    title_l = func.lower(Puzzle.title).label("title_l")
    grouped = (
        select(brand_l, title_l, Puzzle.piece_count)
        .group_by(brand_l, title_l, Puzzle.piece_count)
        .having(func.count() > 1)
        .subquery()
    )
    stmt = (
        select(Puzzle)
        .join(
            grouped,
            and_(
                func.lower(Puzzle.brand) == grouped.c.brand_l,
                func.lower(Puzzle.title) == grouped.c.title_l,
                Puzzle.piece_count == grouped.c.piece_count,
            ),
        )
        .order_by(Puzzle.created_at.asc())
    )
    puzzles = list((await session.execute(stmt)).scalars().all())
    by_key: dict[tuple[str, str, int], list[Puzzle]] = {}
    for puzzle in puzzles:
        key = (puzzle.brand.lower(), puzzle.title.lower(), puzzle.piece_count)
        by_key.setdefault(key, []).append(puzzle)
    return [
        DuplicateGroup(puzzles[0].brand, puzzles[0].title, piece_count, group)
        for (brand, title, piece_count), group in by_key.items()
        if len(group) > 1
        for puzzles in [group]
    ]


async def merge_puzzle(
    session: AsyncSession, duplicate_id: uuid.UUID, target_id: uuid.UUID
) -> Puzzle:
    """Merge a duplicate catalog entry into a target (superuser tooling).

    Module boundary exception (documented, like the stats aggregation): merge
    maintenance re-points rows owned by the collection/completions/timers
    tables by design; there is no service interface for reparenting.

    Per duplicate item: if its workspace already owns the target puzzle, the
    item's completions and timers move to that item and the duplicate item is
    deleted; otherwise the item is re-pointed at the target. The duplicate's
    barcode moves to the target if it lacks one; verification state is carried
    over if the duplicate was verified and the target is not.
    """
    from sqlalchemy import update

    from app.modules.collection.models import CollectionItem
    from app.modules.completions.models import Completion
    from app.modules.timers.models import Timer

    if duplicate_id == target_id:
        raise MergeTargetError("Cannot merge a puzzle into itself")
    duplicate = await get_puzzle(session, duplicate_id)
    target = await get_puzzle(session, target_id)
    if duplicate is None or target is None:
        raise LookupError("Puzzle not found")

    target_items = {
        item.workspace_id: item
        for item in (
            await session.execute(
                select(CollectionItem).where(CollectionItem.puzzle_id == target.id)
            )
        ).scalars()
    }
    dup_items = (
        (
            await session.execute(
                select(CollectionItem).where(CollectionItem.puzzle_id == duplicate.id)
            )
        )
        .scalars()
        .all()
    )
    for item in dup_items:
        kept = target_items.get(item.workspace_id)
        if kept is None:
            item.puzzle_id = target.id
            session.add(item)
            continue
        for model in (Completion, Timer):
            await session.execute(
                update(model).where(model.item_id == item.id).values(item_id=kept.id)
            )
        await session.delete(item)

    # These models declare no ORM relationships, so the unit of work cannot
    # dependency-sort a mixed flush: flush the item re-points/deletes first,
    # then the puzzle delete (FK RESTRICT), then let the target take the
    # duplicate's barcode only after that row is gone (unique index).
    await session.flush()
    dup_barcode = duplicate.barcode
    was_verified = duplicate.verified
    dup_verified_at = duplicate.verified_at
    dup_verified_by = duplicate.verified_by_user_id
    await session.delete(duplicate)
    await session.flush()

    if target.barcode is None and dup_barcode is not None:
        target.barcode = dup_barcode
    if was_verified and not target.verified:
        target.verified = True
        target.verified_at = dup_verified_at
        target.verified_by_user_id = dup_verified_by

    session.add(target)
    await session.commit()
    await session.refresh(target)
    return target


# ---- Box images (v0.4.0) ----

CATALOG_MEDIA_BASE = "/api/v1/media/catalog"
_MAX_IMAGE_EDGE = 2048


class ImageTooLarge(Exception):
    """Upload exceeds MEDIA_MAX_UPLOAD_BYTES (client-side resize prevents it)."""


class ImageInvalid(Exception):
    """The upload is not a decodable image."""


class NothingToMirror(Exception):
    """The entry has no external image URL to mirror."""


class ImageUnavailable(Exception):
    """The external image could not be fetched for mirroring."""


def catalog_image_key(puzzle_id: uuid.UUID) -> str:
    """Stable storage key: re-uploads overwrite instead of accumulating."""
    return f"catalog/{puzzle_id}/box.jpg"


def catalog_media_url(puzzle_id: uuid.UUID) -> str:
    """Relative URL stored in image_url: same-origin behind any proxy."""
    return f"{CATALOG_MEDIA_BASE}/{puzzle_id}"


async def set_puzzle_image(
    session: AsyncSession,
    puzzle: Puzzle,
    user_id: uuid.UUID,
    data: bytes,
    *,
    as_superuser: bool = False,
) -> Puzzle:
    """Attach an uploaded box image to a catalog entry.

    Trust model mirrors correct_puzzle (v0.2.0): a superuser may set any
    entry's image — verified included, provenance untouched — and the
    contributing workspace may set their own unverified entry's image.
    Anyone else is refused: an image is not identity data, so uploading one
    never verifies an entry.
    """
    if puzzle.verified and not as_superuser:
        raise CatalogStateError("Puzzle is already verified; flag it for moderation instead")
    if not as_superuser and not await _is_contributor(session, puzzle, user_id):
        raise ContributionRightsError(
            "Only the contributing workspace or a superuser can change this entry's image"
        )
    return await _store_box_image(session, puzzle, data)


async def _store_box_image(session: AsyncSession, puzzle: Puzzle, data: bytes) -> Puzzle:
    """Validate, normalize, and store image bytes as the entry's box image:
    size cap, decode, EXIF orientation baked in and stripped, RGB JPEG,
    2048px long edge. Shared by the upload path (rights checked by the
    caller) and the mirror path (rehosts bytes image_url already points
    at, so no rights check applies)."""
    from io import BytesIO

    from PIL import Image, ImageOps, UnidentifiedImageError

    from app.core.config import get_settings
    from app.core.storage import get_storage

    if len(data) > get_settings().media_max_upload_bytes:
        raise ImageTooLarge()
    try:
        image: Image.Image = Image.open(BytesIO(data))
        image.load()
    except (UnidentifiedImageError, OSError):
        raise ImageInvalid() from None
    image = ImageOps.exif_transpose(image)
    if image.mode != "RGB":
        image = image.convert("RGB")
    image.thumbnail((_MAX_IMAGE_EDGE, _MAX_IMAGE_EDGE))  # aspect-preserving, never upscales
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=90)

    await get_storage().put(catalog_image_key(puzzle.id), buffer.getvalue(), "image/jpeg")
    puzzle.image_url = catalog_media_url(puzzle.id)
    session.add(puzzle)
    await session.commit()
    await session.refresh(puzzle)
    return puzzle


async def read_puzzle_image(puzzle_id: uuid.UUID) -> bytes | None:
    """Bytes of a stored box image, if one exists (public media route)."""
    from app.core.storage import StorageNotFound, get_storage

    try:
        return await get_storage().get(catalog_image_key(puzzle_id))
    except StorageNotFound:
        return None


async def mirror_puzzle_image(session: AsyncSession, puzzle: Puzzle) -> Puzzle:
    """Rehost an entry's external image URL into local storage (v0.10.2).

    Tracking protection (Firefox ETP, uBlock, Safari ITP) blocks
    third-party image CDNs, so entries created by URL ingest — which keep
    the store's CDN URL — render blank for many users. Any authenticated
    user may trigger the mirror: it is infrastructure, not a metadata
    edit. The bytes come from image_url itself, so the picture never
    changes and the correction rights model does not apply;
    set_puzzle_image keeps its checks for real content changes.
    """
    from app.modules.url_ingest import service as url_ingest_service

    url = (puzzle.image_url or "").strip()
    if not url.startswith(("http://", "https://")):
        raise NothingToMirror()
    fetched = await url_ingest_service.fetch_image(url)
    if fetched is None:
        raise ImageUnavailable()
    data, _content_type = fetched
    return await _store_box_image(session, puzzle, data)
