"""Collection service: workspace-scoped collection items, tags, filtering.

Scoping rule (build plan §5): every query is filtered to workspaces the user
is a member of, via the workspace module's service interface. There is no code
path that returns items across that boundary.
"""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date

from sqlalchemy import Select, and_, delete, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.catalog import service as catalog_service
from app.modules.catalog.models import Puzzle
from app.modules.catalog.schemas import PuzzleCreate
from app.modules.collection.models import (
    STATUS_COMPLETED,
    STATUS_IN_PROGRESS,
    STATUS_LENT_OUT,
    STATUS_TRADED_AWAY,
    CollectionItem,
    ItemRating,
    Tag,
    TagLink,
)
from app.modules.collection.schemas import ItemUpdate, PackBoxIn, PackMemberIn
from app.modules.workspace import service as workspace_service


class ItemNotFound(Exception):
    """The item does not exist or is not in any of the user's workspaces."""


class LenderError(Exception):
    """A status transition violated the lent-out rules."""


@dataclass(frozen=True)
class ItemInfo:
    """Item data passed across module boundaries without leaking ORM objects."""

    id: uuid.UUID
    workspace_id: uuid.UUID
    status: str
    piece_count: int


def record_completed(item: CollectionItem, when: date | None = None) -> None:
    """Stamp the permanent completion record (v0.24): the earliest known
    date the item was finished.

    Never clears — a later status move (traded away, lent out, wishlist)
    answers "where is it now", while this answers "did we ever finish it".
    The earliest-date rule keeps a backdated completion truthful.
    """
    if when is None:
        when = date.today()
    if item.completed_at is None or when < item.completed_at:
        item.completed_at = when


def normalize_tag_name(name: str) -> str:
    return " ".join(name.split()).strip()


async def _require_membership(
    session: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID
) -> None:
    role = await workspace_service.get_membership_role(session, workspace_id, user_id)
    if role is None:
        raise ItemNotFound()


def _items_join(
    workspace_ids: list[uuid.UUID],
) -> Select:
    """CollectionItem + Puzzle pairs scoped to the given workspaces.

    The explicit inner join (rather than joinedload) keeps filtering, ordering,
    and counting straightforward, and means no lazy loads afterwards.
    """
    return (
        select(CollectionItem, Puzzle)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        .where(CollectionItem.workspace_id.in_(workspace_ids))
    )


def _apply_filters(
    stmt: Select,
    *,
    q: str | None = None,
    status: str | None = None,
    brand: str | None = None,
    tag: str | None = None,
    min_pieces: int | None = None,
    max_pieces: int | None = None,
):
    if q:
        like = f"%{q.strip()}%"
        stmt = stmt.where(
            Puzzle.brand.ilike(like) | Puzzle.title.ilike(like) | Puzzle.artist.ilike(like)
        )
    if status:
        stmt = stmt.where(CollectionItem.status == status)
    if brand:
        stmt = stmt.where(Puzzle.brand.ilike(brand.strip()))
    if min_pieces is not None:
        stmt = stmt.where(Puzzle.piece_count >= min_pieces)
    if max_pieces is not None:
        stmt = stmt.where(Puzzle.piece_count <= max_pieces)
    if tag:
        stmt = (
            stmt.join(TagLink, TagLink.item_id == CollectionItem.id)
            .join(Tag, Tag.id == TagLink.tag_id)
            .where(Tag.name.ilike(normalize_tag_name(tag)))
        )
    return stmt


async def add_item(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    workspace_id: uuid.UUID | None,
    puzzle_id: uuid.UUID | None,
    puzzle_fields: PuzzleCreate | None,
    status: str,
    storage_location: str | None,
    missing_pieces: int,
    borrower: str | None,
    lent_out_at: date | None,
    notes: str | None,
    tags: list[str],
    completed_at: date | None = None,
) -> tuple[CollectionItem, Puzzle]:
    """Add a puzzle to a workspace: find-or-create the catalog entry, then the item.

    The default workspace is the user's personal one (solo use case: zero taps).
    """
    if workspace_id is None:
        workspace = await workspace_service.ensure_personal_workspace(session, user_id, "puzzler")
        workspace_id = workspace.id
    else:
        await _require_membership(session, user_id, workspace_id)

    if puzzle_id is not None:
        puzzle = await catalog_service.get_puzzle(session, puzzle_id)
        if puzzle is None:
            raise ItemNotFound()
    else:
        if puzzle_fields is None:
            raise ValueError("puzzle_id or puzzle_fields is required")
        puzzle, _created = await catalog_service.find_or_create_puzzle(
            session,
            brand=puzzle_fields.brand,
            title=puzzle_fields.title,
            piece_count=puzzle_fields.piece_count,
            barcode=puzzle_fields.barcode,
            artist=puzzle_fields.artist,
            dimensions=puzzle_fields.dimensions,
            image_url=puzzle_fields.image_url,
            contributing_workspace_id=workspace_id,
            pack_index=puzzle_fields.pack_index,
            pack_size=puzzle_fields.pack_size,
            pack_label=puzzle_fields.pack_label,
        )

    item = CollectionItem(
        workspace_id=workspace_id,
        puzzle_id=puzzle.id,
        status=status,
        storage_location=storage_location,
        missing_pieces=missing_pieces,
        notes=notes,
    )
    if status == STATUS_LENT_OUT:
        item.borrower = borrower
        item.lent_out_at = lent_out_at or date.today()
    if status == STATUS_COMPLETED:
        record_completed(item, completed_at)
    session.add(item)
    await session.flush()
    await _set_tags(session, item, tags)
    await session.commit()
    return await get_item_pair(session, item.id)


async def get_item_pair(session: AsyncSession, item_id: uuid.UUID) -> tuple[CollectionItem, Puzzle]:
    """Unscoped pair fetch for code that already validated scoping."""
    stmt = (
        select(CollectionItem, Puzzle)
        .join(Puzzle, Puzzle.id == CollectionItem.puzzle_id)
        .where(CollectionItem.id == item_id)
    )
    row = (await session.execute(stmt.limit(1))).one()
    return row[0], row[1]


async def add_pack(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    workspace_id: uuid.UUID | None,
    box: PackBoxIn,
    members: list[PackMemberIn],
    status: str,
    storage_location: str | None,
    missing_pieces: int,
    borrower: str | None,
    lent_out_at: date | None,
    notes: str | None,
    tags: list[str],
) -> list[tuple[CollectionItem, Puzzle]]:
    """Add a whole multi-puzzle package (v0.23): one catalog row per member
    sharing the box facts, one collection item per member — in one
    transaction, so a failed add never leaves half a box on the shelf.

    Catalog dedupe: a barcode that already names a pack reuses its member
    rows when the contents line up (a deliberate second box); a barcode on
    a single puzzle, or pack contents that disagree with the catalog,
    refuses with CatalogConflict rather than forking the truth.
    """
    if workspace_id is None:
        workspace = await workspace_service.ensure_personal_workspace(session, user_id, "puzzler")
        workspace_id = workspace.id
    else:
        await _require_membership(session, user_id, workspace_id)

    pack_size = len(members)
    barcode = catalog_service.normalize_barcode(box.barcode) if box.barcode else None

    puzzles: list[Puzzle] = []
    if barcode:
        rows = (
            (
                await session.execute(
                    select(Puzzle).where(Puzzle.barcode == barcode).order_by(Puzzle.pack_index)
                )
            )
            .scalars()
            .all()
        )
        if any(row.pack_index is None for row in rows):
            raise catalog_service.CatalogConflict(
                "BARCODE_TAKEN_SINGLE: this barcode is already catalogued as a single puzzle"
            )
        if rows:
            if len(rows) != pack_size or any(
                row.piece_count != member.piece_count
                for row, member in zip(rows, members, strict=True)
            ):
                raise catalog_service.CatalogConflict(
                    f"PACK_CONTENTS_MISMATCH: this barcode is catalogued as a "
                    f"{len(rows)}-puzzle pack with different contents"
                )
            puzzles = list(rows)
    if not puzzles:
        for index, member in enumerate(members, start=1):
            puzzle, _created = await catalog_service.find_or_create_puzzle(
                session,
                brand=box.brand,
                title=box.title,
                piece_count=member.piece_count,
                barcode=barcode,
                artist=box.artist,
                dimensions=box.dimensions,
                image_url=box.image_url,
                contributing_workspace_id=workspace_id,
                pack_index=index,
                pack_size=pack_size,
                pack_label=member.label,
            )
            puzzles.append(puzzle)

    items: list[CollectionItem] = []
    for puzzle in puzzles:
        item = CollectionItem(
            workspace_id=workspace_id,
            puzzle_id=puzzle.id,
            status=status,
            storage_location=storage_location,
            missing_pieces=missing_pieces,
            notes=notes,
        )
        if status == STATUS_LENT_OUT:
            item.borrower = borrower
            item.lent_out_at = lent_out_at or date.today()
        if status == STATUS_COMPLETED:
            record_completed(item)
        session.add(item)
        await session.flush()
        await _set_tags(session, item, tags)
        items.append(item)
    await session.commit()

    return [await get_item_pair(session, item.id) for item in items]


async def pack_siblings(
    session: AsyncSession, item_id: uuid.UUID, user_id: uuid.UUID
) -> list[tuple[CollectionItem, Puzzle]] | None:
    """The user's items on the other member rows of the same package
    (v0.23). None when the item is missing or outside their workspaces;
    empty for singles (nothing to relate)."""
    pair = await get_item_for_user(session, item_id, user_id)
    if pair is None:
        return None
    _item, puzzle = pair
    if puzzle.barcode is None or puzzle.pack_index is None:
        return []
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return []
    stmt = (
        _items_join(workspace_ids)
        .where(
            Puzzle.barcode == puzzle.barcode,
            Puzzle.pack_index.is_not(None),
            Puzzle.id != puzzle.id,
        )
        .order_by(Puzzle.pack_index.asc())
    )
    rows = (await session.execute(stmt)).all()
    return [(row[0], row[1]) for row in rows]


async def get_item_for_user(
    session: AsyncSession, item_id: uuid.UUID, user_id: uuid.UUID
) -> tuple[CollectionItem, Puzzle] | None:
    """Scoped item lookup: None when missing or outside the user's workspaces."""
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return None
    stmt = _items_join(workspace_ids).where(CollectionItem.id == item_id)
    row = (await session.execute(stmt.limit(1))).one_or_none()
    if row is None:
        return None
    return row[0], row[1]


async def get_item_info(
    session: AsyncSession, item_id: uuid.UUID, user_id: uuid.UUID
) -> ItemInfo | None:
    """Service interface for other modules: scoped lookup without ORM objects."""
    pair = await get_item_for_user(session, item_id, user_id)
    if pair is None:
        return None
    item, puzzle = pair
    return ItemInfo(
        id=item.id,
        workspace_id=item.workspace_id,
        status=item.status,
        piece_count=puzzle.piece_count,
    )


async def list_items(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    q: str | None = None,
    status: str | None = None,
    brand: str | None = None,
    tag: str | None = None,
    min_pieces: int | None = None,
    max_pieces: int | None = None,
    sort: str = "created_desc",
    limit: int = 50,
    offset: int = 0,
    include_traded: bool = False,
) -> tuple[list[tuple[CollectionItem, Puzzle]], int]:
    """Search + filters + pagination across all the user's workspaces.

    v0.24: traded-away items leave the default view (the shelf reads as
    "what I have"), unless ``include_traded`` asks for the history or a
    status filter names them explicitly.
    """
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return [], 0

    filtered = _apply_filters(
        _items_join(workspace_ids),
        q=q,
        status=status,
        brand=brand,
        tag=tag,
        min_pieces=min_pieces,
        max_pieces=max_pieces,
    )
    if status is None and not include_traded:
        filtered = filtered.where(CollectionItem.status != STATUS_TRADED_AWAY)

    id_subquery = filtered.with_only_columns(CollectionItem.id).distinct().subquery()
    total = (await session.execute(select(func.count()).select_from(id_subquery))).scalar_one()

    order = {
        "created_desc": CollectionItem.created_at.desc(),
        "created_asc": CollectionItem.created_at.asc(),
        "title_asc": Puzzle.title.asc(),
        "pieces_desc": Puzzle.piece_count.desc(),
        "pieces_asc": Puzzle.piece_count.asc(),
    }.get(sort, CollectionItem.created_at.desc())

    stmt = filtered.order_by(order).offset(offset).limit(limit)
    rows = (await session.execute(stmt)).all()
    return [(row[0], row[1]) for row in rows], total


async def find_duplicates(
    session: AsyncSession,
    user_id: uuid.UUID,
    *,
    brand: str | None = None,
    title: str | None = None,
    barcode: str | None = None,
) -> list[tuple[CollectionItem, Puzzle]]:
    """v0.22 duplicate guard: does the user already hold this puzzle?

    Matches the same brand+title (case- and whitespace-insensitive — the
    same tolerance as the tag suggestions, so "Ravensburger" meets
    "ravensburger ") or the same barcode, across every workspace they can
    see (a shared household's shelf counts). Any status matches — a
    wishlist or traded-away hit is exactly the duplicate worth naming.
    Nothing usable to match on means no matches, never an error: the guard
    is a courtesy stop, not a gate.
    """
    brand_clean = (brand or "").strip().lower()
    title_clean = (title or "").strip().lower()
    barcode_clean = (barcode or "").strip()

    match = None
    if brand_clean and title_clean:
        match = and_(
            func.lower(func.trim(Puzzle.brand)) == brand_clean,
            func.lower(func.trim(Puzzle.title)) == title_clean,
        )
    if barcode_clean:
        barcode_match = Puzzle.barcode == barcode_clean
        match = barcode_match if match is None else or_(match, barcode_match)
    if match is None:
        return []

    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return []

    stmt = (
        _items_join(workspace_ids).where(match).order_by(CollectionItem.created_at.desc()).limit(5)
    )
    rows = (await session.execute(stmt)).all()
    return [(row[0], row[1]) for row in rows]


async def update_item(
    session: AsyncSession,
    item_id: uuid.UUID,
    user_id: uuid.UUID,
    patch: ItemUpdate,
) -> tuple[CollectionItem, Puzzle]:
    """Update item fields. Lent-out rules (build plan §4):
    - moving to lent_out requires a borrower; lent_out_at defaults to today
    - leaving lent_out clears borrower and lent_out_at
    """
    pair = await get_item_for_user(session, item_id, user_id)
    if pair is None:
        raise ItemNotFound()
    item = pair[0]

    for field, value in patch.model_dump(exclude_unset=True).items():
        if field in {"tags", "status", "borrower", "lent_out_at"}:
            continue
        setattr(item, field, value)

    if patch.status is not None and patch.status != item.status:
        if patch.status == STATUS_LENT_OUT:
            borrower = patch.borrower or item.borrower
            if not borrower:
                raise LenderError("BORROWER_REQUIRED")
            item.borrower = borrower
            item.lent_out_at = patch.lent_out_at or date.today()
        else:
            item.borrower = None
            item.lent_out_at = None
        item.status = patch.status
        if item.status == STATUS_COMPLETED:
            record_completed(item)
    elif item.status == STATUS_LENT_OUT and patch.borrower:
        # Already lent out; update the borrower without a status change.
        item.borrower = patch.borrower

    # Traded away means it left the shelf for good (v0.22): a storage
    # location on a puzzle you no longer have is stale data waiting to
    # confuse someone. Cleared whenever the item lands in (or is touched
    # while in) traded_away, mirroring the lent-out borrower rules.
    if item.status == STATUS_TRADED_AWAY:
        item.storage_location = None

    if patch.tags is not None:
        await _set_tags(session, item, patch.tags)

    await session.commit()
    return await get_item_pair(session, item.id)


async def delete_item(session: AsyncSession, item_id: uuid.UUID, user_id: uuid.UUID) -> None:
    pair = await get_item_for_user(session, item_id, user_id)
    if pair is None:
        raise ItemNotFound()
    await session.delete(pair[0])
    await session.commit()


async def mark_in_progress(session: AsyncSession, item_id: uuid.UUID) -> None:
    """Flip an item to in_progress (v0.21) — a started timer means the puzzle
    is being worked on, whatever the shelf status said (unopened puzzle taken
    off the shelf, or a completed one pulled out for a re-solve).

    The mirror of mark_completed. Lent_out is deliberately left alone: timing
    a lent puzzle must not silently wipe the loan record. No-op when already
    in progress.
    """
    item = await session.get(CollectionItem, item_id)
    if item is None or item.status in (STATUS_IN_PROGRESS, STATUS_LENT_OUT):
        return
    item.status = STATUS_IN_PROGRESS


async def mark_completed(
    session: AsyncSession, item_id: uuid.UUID, finished_at: date | None = None
) -> None:
    """Flip an item to completed (v0.17) — a logged completion means it was
    finished, whatever the shelf status said.

    Called by the completions module after its own scoping check, so no
    user scoping here. No-op on status when already completed (updated_at
    untouched), but the permanent completion record still takes the
    completion's date (v0.24) — a backdated second solve moves the
    earliest-known date back. Leaving lent_out clears the lending fields,
    same rule as update_item.
    """
    item = await session.get(CollectionItem, item_id)
    if item is None:
        return
    record_completed(item, finished_at)
    if item.status == STATUS_COMPLETED:
        return
    if item.status == STATUS_LENT_OUT:
        item.borrower = None
        item.lent_out_at = None
    item.status = STATUS_COMPLETED


async def set_rating(
    session: AsyncSession, user_id: uuid.UUID, item_id: uuid.UUID, rating: int | None
) -> int | None:
    """Set or clear the current member's rating for an item (v0.16).

    Upsert by (user_id, item_id) — the latest opinion wins. ``rating=None``
    removes the row entirely. Returns the stored rating (or None).
    """
    pair = await get_item_for_user(session, item_id, user_id)
    if pair is None:
        raise ItemNotFound()

    stmt = select(ItemRating).where(ItemRating.user_id == user_id, ItemRating.item_id == item_id)
    existing = (await session.execute(stmt)).scalar_one_or_none()
    if rating is None:
        if existing is not None:
            await session.delete(existing)
            await session.commit()
        return None
    if existing is None:
        session.add(ItemRating(user_id=user_id, item_id=item_id, rating=rating))
    else:
        existing.rating = rating
    await session.commit()
    return rating


async def ratings_map(
    session: AsyncSession, user_id: uuid.UUID, item_ids: list[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """The current member's ratings for the given items, in one query."""
    if not item_ids:
        return {}
    stmt = select(ItemRating.item_id, ItemRating.rating).where(
        ItemRating.user_id == user_id, ItemRating.item_id.in_(item_ids)
    )
    return {item_id: rating for item_id, rating in (await session.execute(stmt)).all()}


async def _set_tags(session: AsyncSession, item: CollectionItem, names: list[str]) -> None:
    """Replace the item's tags with the given names (tags are created as needed).

    v0.17: matching is case-insensitive — "Flowers" reuses the existing
    "flowers" tag instead of forking a near-duplicate. First-seen casing
    wins within a request; an existing tag keeps its casing.
    """
    deduped: list[str] = []
    seen: set[str] = set()
    for raw in names:
        name = normalize_tag_name(raw)
        if name and name.lower() not in seen:
            seen.add(name.lower())
            deduped.append(name)

    await session.execute(delete(TagLink).where(TagLink.item_id == item.id))
    for name in deduped:
        # limit(1): pre-v0.17 data may hold case variants of the same tag;
        # reuse whichever exists rather than failing on the ambiguity.
        stmt = (
            select(Tag)
            .where(Tag.workspace_id == item.workspace_id, func.lower(Tag.name) == name.lower())
            .limit(1)
        )
        tag = (await session.execute(stmt)).scalar_one_or_none()
        if tag is None:
            tag = Tag(workspace_id=item.workspace_id, name=name)
            session.add(tag)
            await session.flush()
        session.add(TagLink(tag_id=tag.id, item_id=item.id))
    await session.flush()


async def tag_names_map(
    session: AsyncSession, item_ids: list[uuid.UUID]
) -> dict[uuid.UUID, list[str]]:
    """All tags for the given items in one query."""
    if not item_ids:
        return {}
    stmt = (
        select(TagLink.item_id, Tag.name)
        .join(Tag, Tag.id == TagLink.tag_id)
        .where(TagLink.item_id.in_(item_ids))
        .order_by(Tag.name)
    )
    result: dict[uuid.UUID, list[str]] = {}
    for item_id, name in (await session.execute(stmt)).all():
        result.setdefault(item_id, []).append(name)
    return result


async def list_tags(session: AsyncSession, user_id: uuid.UUID) -> list[Tag]:
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return []
    stmt = select(Tag).where(Tag.workspace_id.in_(workspace_ids)).order_by(func.lower(Tag.name))
    return list((await session.execute(stmt)).scalars().all())


# v0.17 suggestion lists: reuse beats retype (and near-duplicate typos).
SUGGESTIONS_CAP = 100


async def _distinct_values(
    session: AsyncSession, workspace_ids: list[uuid.UUID], column
) -> list[str]:
    """Distinct non-empty values for a free-text column, most-used first."""
    stmt = (
        select(column, func.count().label("uses"))
        .where(CollectionItem.workspace_id.in_(workspace_ids), column.isnot(None), column != "")
        .group_by(column)
        .order_by(func.count().desc(), column.asc())
        .limit(SUGGESTIONS_CAP)
    )
    return [value for value, _uses in (await session.execute(stmt)).all()]


async def suggestions(session: AsyncSession, user_id: uuid.UUID) -> dict[str, list[str]]:
    """Free-text values the user has used before: tags, storage locations,
    and current lender names — the datalist source for the add/edit forms.

    Household note: scoped to all the user's workspaces, so a shared
    catalog's tags and shelf names flow to every member.
    """
    workspace_ids = await workspace_service.list_workspace_ids(session, user_id)
    if not workspace_ids:
        return {"tags": [], "locations": [], "borrowers": []}
    tags = [tag.name for tag in await list_tags(session, user_id)]
    locations = await _distinct_values(session, workspace_ids, CollectionItem.storage_location)
    borrowers = await _distinct_values(session, workspace_ids, CollectionItem.borrower)
    return {"tags": tags, "locations": locations, "borrowers": borrowers}


async def export_rows(session: AsyncSession, user_id: uuid.UUID) -> list[dict]:
    """Full collection export as plain dicts (router renders CSV or JSON)."""
    # Deferred import: completions imports this module for its scoped item
    # check, so a top-level import would be circular at load time.
    from app.modules.completions import service as completions_service

    pairs, _total = await list_items(session, user_id, limit=1_000_000, include_traded=True)
    item_ids = [item.id for item, _ in pairs]
    tags = await tag_names_map(session, item_ids)
    counts = await completions_service.count_by_item(session, item_ids)
    ratings = await ratings_map(session, user_id, item_ids)

    return [
        {
            "id": str(item.id),
            "workspace_id": str(item.workspace_id),
            "brand": puzzle.brand,
            "title": puzzle.title,
            "piece_count": puzzle.piece_count,
            "pack_index": puzzle.pack_index,
            "pack_size": puzzle.pack_size,
            "pack_label": puzzle.pack_label,
            "artist": puzzle.artist,
            "dimensions": puzzle.dimensions,
            "barcode": puzzle.barcode,
            "image_url": puzzle.image_url,
            "status": item.status,
            "storage_location": item.storage_location,
            "missing_pieces": item.missing_pieces,
            # v0.16: the exporter's own rating (per-member private).
            "your_rating": ratings.get(item.id),
            "borrower": item.borrower,
            "lent_out_at": item.lent_out_at.isoformat() if item.lent_out_at else None,
            "completed_at": item.completed_at.isoformat() if item.completed_at else None,
            "notes": item.notes,
            "tags": tags.get(item.id, []),
            "completions_count": counts.get(item.id, 0),
            "created_at": item.created_at.isoformat(),
        }
        for item, puzzle in pairs
    ]


# ---- CSV import (v0.4.0) ----

IMPORT_MAX_ROWS = 5_000
IMPORT_MAX_BYTES = 5 * 1024 * 1024
IMPORT_REQUIRED_FIELDS = ("brand", "title", "piece_count")


class ImportInvalid(Exception):
    """The file itself cannot be processed (encoding, header, or size)."""


@dataclass
class ImportRowError:
    row: int
    reason: str


@dataclass
class ImportReport:
    imported: int
    failed: int
    errors: list[ImportRowError]


def _import_headers(fieldnames: Sequence[str]) -> dict[str, str]:
    """Lowercased header -> original column name (headers match any case)."""
    return {name.strip().lower(): name for name in fieldnames}


def _cell(row: dict[str, str], headers: dict[str, str], name: str) -> str | None:
    raw = row.get(headers.get(name, name), "")
    value = str(raw or "").strip()
    return value or None


def _optional_int(row: dict[str, str], headers: dict[str, str], name: str) -> int | None:
    """An optional positive CSV column: blank means absent, garbage raises."""
    raw = _cell(row, headers, name)
    if raw is None:
        return None
    try:
        value = int(raw)
        if value <= 0:
            raise ValueError
    except ValueError:
        raise ValueError(f"{name} must be a positive number (got {raw!r})") from None
    return value


def _parse_import_row(
    number: int, row: dict[str, str], headers: dict[str, str]
) -> tuple[dict[str, object] | None, str | None]:
    """One CSV row -> add_item kwargs, or the reason it cannot be imported."""
    from app.modules.collection.models import ITEM_STATUSES

    brand = _cell(row, headers, "brand")
    title = _cell(row, headers, "title")
    if not brand or not title:
        return None, "brand and title are required"

    piece_raw = _cell(row, headers, "piece_count")
    try:
        piece_count = int(str(piece_raw))
        if piece_count <= 0:
            raise ValueError
    except (TypeError, ValueError):
        return None, f"piece_count must be a positive number (got {piece_raw!r})"

    status = _cell(row, headers, "status") or "unopened"
    if status not in ITEM_STATUSES:
        return None, f"status must be one of {', '.join(ITEM_STATUSES)} (got {status!r})"

    borrower = _cell(row, headers, "borrower")
    if status == STATUS_LENT_OUT and not borrower:
        return None, "borrower is required when status is lent_out"

    missing_raw = _cell(row, headers, "missing_pieces")
    try:
        missing_pieces = int(str(missing_raw or "0"))
        if missing_pieces < 0:
            raise ValueError
    except ValueError:
        return None, f"missing_pieces must be zero or more (got {missing_raw!r})"

    rating_raw = _cell(row, headers, "your_rating")
    if rating_raw is None:
        your_rating = None
    else:
        try:
            your_rating = int(rating_raw)
            if not 1 <= your_rating <= 5:
                raise ValueError
        except ValueError:
            return None, f"your_rating must be 1-5 (got {rating_raw!r})"

    lent_raw = _cell(row, headers, "lent_out_at")
    lent_out_at = None
    if lent_raw is not None:
        try:
            lent_out_at = date.fromisoformat(lent_raw)
        except ValueError:
            return None, f"lent_out_at must be an ISO date (got {lent_raw!r})"

    # The permanent completion record (v0.24) round-trips with the export.
    completed_raw = _cell(row, headers, "completed_at")
    completed_at = None
    if completed_raw is not None:
        try:
            completed_at = date.fromisoformat(completed_raw)
        except ValueError:
            return None, f"completed_at must be an ISO date (got {completed_raw!r})"

    tags_raw = _cell(row, headers, "tags")
    tags = [tag.strip() for tag in (tags_raw or "").split(";") if tag.strip()]

    # Pack columns (v0.23): a member row carries its position and the box
    # size; both or neither. Piece count is the member's own.
    try:
        pack_index = _optional_int(row, headers, "pack_index")
        pack_size = _optional_int(row, headers, "pack_size")
    except ValueError as exc:
        return None, str(exc)
    if (pack_index is None) != (pack_size is None):
        return None, "pack_index and pack_size are both required for a pack member"

    return {
        "puzzle_fields": PuzzleCreate(
            brand=brand,
            title=title,
            piece_count=piece_count,
            barcode=_cell(row, headers, "barcode"),
            artist=_cell(row, headers, "artist"),
            dimensions=_cell(row, headers, "dimensions"),
            image_url=_cell(row, headers, "image_url"),
            pack_index=pack_index,
            pack_size=pack_size,
            pack_label=_cell(row, headers, "pack_label"),
        ),
        "status": status,
        "storage_location": _cell(row, headers, "storage_location"),
        "missing_pieces": missing_pieces,
        "your_rating": your_rating,
        "borrower": borrower,
        "lent_out_at": lent_out_at,
        "completed_at": completed_at,
        "notes": _cell(row, headers, "notes"),
        "tags": tags,
    }, None


async def import_csv(session: AsyncSession, user_id: uuid.UUID, data: bytes) -> ImportReport:
    """Import a CSV into the user's personal workspace, row by row.

    Accepts whatever export produces (unknown columns ignored, headers
    case-insensitive). Catalog rows find-or-create via the add pipeline, so
    barcode matches reuse the existing community entry. Row-level failures
    are collected in the report — one bad row never aborts the batch.
    """
    import csv
    import io

    try:
        text = data.decode("utf-8-sig")  # Excel exports a BOM
    except UnicodeDecodeError:
        raise ImportInvalid(
            "The file must be UTF-8 text (a CSV export or spreadsheet save-as)"
        ) from None

    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        raise ImportInvalid("The file has no header row")
    headers = _import_headers(reader.fieldnames)
    missing = [f for f in IMPORT_REQUIRED_FIELDS if f not in headers]
    if missing:
        raise ImportInvalid(f"Missing required column(s): {', '.join(missing)}")

    errors: list[ImportRowError] = []
    imported = 0
    for number, row in enumerate(reader, start=1):
        if number > IMPORT_MAX_ROWS:
            raise ImportInvalid(f"The file has more than {IMPORT_MAX_ROWS} rows")
        kwargs, reason = _parse_import_row(number, row, headers)
        if reason is not None or kwargs is None:
            errors.append(ImportRowError(number, reason or "Could not read the row"))
            continue
        # Ratings live on their own per-member rows (v0.16), not on the item.
        popped: object = kwargs.pop("your_rating", None)
        your_rating: int | None = popped if isinstance(popped, int) else None
        try:
            item, _puzzle = await add_item(
                session,
                user_id,
                workspace_id=None,
                puzzle_id=None,
                **kwargs,  # type: ignore[arg-type]
            )
            if your_rating is not None:
                await set_rating(session, user_id, item.id, your_rating)
        except Exception as exc:  # noqa: BLE001 — one bad row never aborts the batch
            await session.rollback()
            errors.append(ImportRowError(number, f"Could not import: {exc}"))
            continue
        imported += 1
    return ImportReport(imported=imported, failed=len(errors), errors=errors)
