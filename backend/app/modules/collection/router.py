import csv
import io
import uuid
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    UploadFile,
    status,
)
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.auth.deps import current_user
from app.modules.auth.models import User
from app.modules.catalog.schemas import PuzzleOut
from app.modules.catalog.service import CatalogConflict, PackBarcodeConflict
from app.modules.collection import service
from app.modules.collection.models import CollectionItem
from app.modules.collection.schemas import (
    CollectionItemOut,
    CollectionListOut,
    DuplicateListOut,
    DuplicateOut,
    ImportReportOut,
    ImportRowErrorOut,
    ItemCreate,
    ItemUpdate,
    PackAddIn,
    PackAddOut,
    RatingOut,
    RatingUpdate,
    SuggestionsOut,
    TagOut,
)
from app.modules.completions import service as completions_service
from app.modules.completions.schemas import MemberCompletionOut

router = APIRouter(prefix="/collection", tags=["collection"])

# Column order for CSV exports (must match export_rows keys).
EXPORT_FIELDS = [
    "id",
    "workspace_id",
    "brand",
    "title",
    "piece_count",
    "pack_index",
    "pack_size",
    "pack_label",
    "artist",
    "dimensions",
    "barcode",
    "image_url",
    "status",
    "storage_location",
    "missing_pieces",
    "your_rating",
    "borrower",
    "lent_out_at",
    "completed_at",
    "notes",
    "tags",
    "completions_count",
    "created_at",
]


@router.post(
    "/items",
    response_model=CollectionItemOut,
    status_code=status.HTTP_201_CREATED,
    summary="Add a puzzle to a collection (new catalog fields or an existing puzzle)",
)
async def add_item(
    body: ItemCreate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> CollectionItemOut:
    # Capture before any session work: a rollback mid-request (e.g. the
    # barcode dedupe race) expires ORM instances, and a later user.id access
    # would lazy-load outside async context.
    user_id = user.id
    try:
        item, puzzle = await service.add_item(
            session,
            user_id,
            workspace_id=body.workspace_id,
            puzzle_id=body.puzzle_id,
            puzzle_fields=body.puzzle,
            status=body.status,
            storage_location=body.storage_location,
            missing_pieces=body.missing_pieces,
            borrower=body.borrower,
            lent_out_at=body.lent_out_at,
            notes=body.notes,
            tags=body.tags,
        )
    except service.ItemNotFound:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Puzzle or workspace not found"
        ) from None
    except PackBarcodeConflict as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from None
    except CatalogConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from None
    return await _item_out(session, user_id, item, puzzle)


@router.post(
    "/items/pack",
    response_model=PackAddOut,
    status_code=status.HTTP_201_CREATED,
    summary="Add a whole multi-puzzle package: one catalog row and one item per member",
)
async def add_pack(
    body: PackAddIn,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PackAddOut:
    """v0.23: a single box holding several puzzles — shared box facts, one
    item per member so each lives its own lifecycle (status, solves, loans).
    One transaction: no half boxes."""
    user_id = user.id
    try:
        pairs = await service.add_pack(
            session,
            user_id,
            workspace_id=body.workspace_id,
            box=body.pack,
            members=body.members,
            status=body.status,
            storage_location=body.storage_location,
            missing_pieces=body.missing_pieces,
            borrower=body.borrower,
            lent_out_at=body.lent_out_at,
            notes=body.notes,
            tags=body.tags,
        )
    except service.ItemNotFound:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Workspace not found") from None
    except CatalogConflict as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from None
    out = [await _item_out(session, user_id, item, puzzle) for item, puzzle in pairs]
    return PackAddOut(items=out)


@router.get(
    "/items",
    response_model=CollectionListOut,
    summary="Search and filter the current user's collection",
)
async def list_items(
    q: str | None = None,
    status_filter: str | None = Query(None, alias="status"),
    brand: str | None = None,
    tag: str | None = None,
    min_pieces: int | None = Query(None, ge=0),
    max_pieces: int | None = Query(None, ge=0),
    sort: str = "created_desc",
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    include_traded: bool = Query(False),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> CollectionListOut:
    pairs, total = await service.list_items(
        session,
        user.id,
        q=q,
        status=status_filter,
        brand=brand,
        tag=tag,
        min_pieces=min_pieces,
        max_pieces=max_pieces,
        sort=sort,
        limit=limit,
        offset=offset,
        include_traded=include_traded,
    )
    item_ids = [item.id for item, _ in pairs]
    tags = await service.tag_names_map(session, item_ids)
    counts = await completions_service.count_by_item(session, item_ids)
    household = await completions_service.household_summaries(session, item_ids)
    ratings = await service.ratings_map(session, user.id, item_ids)
    return CollectionListOut(
        items=[
            _assemble(
                item,
                puzzle,
                tags.get(item.id, []),
                counts.get(item.id, 0),
                household.get(item.id, []),
                ratings.get(item.id),
            )
            for item, puzzle in pairs
        ],
        total=total,
    )


@router.get(
    "/items/{item_id}",
    response_model=CollectionItemOut,
    summary="Get one collection item",
)
async def get_item(
    item_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> CollectionItemOut:
    pair = await service.get_item_for_user(session, item_id, user.id)
    if pair is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Item not found")
    item, puzzle = pair
    return await _item_out(session, user.id, item, puzzle)


@router.patch(
    "/items/{item_id}",
    response_model=CollectionItemOut,
    summary="Update a collection item (status, location, notes, tags, ...)",
)
async def update_item(
    item_id: uuid.UUID,
    body: ItemUpdate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> CollectionItemOut:
    try:
        item, puzzle = await service.update_item(session, item_id, user.id, body)
    except service.ItemNotFound:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Item not found") from None
    except service.LenderError:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="BORROWER_REQUIRED: lender name is required for lent_out status",
        ) from None
    return await _item_out(session, user.id, item, puzzle)


@router.delete(
    "/items/{item_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Remove a puzzle from the collection",
)
async def delete_item(
    item_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    try:
        await service.delete_item(session, item_id, user.id)
    except service.ItemNotFound:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Item not found") from None
    return None


@router.get(
    "/items/{item_id}/siblings",
    response_model=CollectionListOut,
    summary="The user's other puzzles from the same multi-puzzle box",
)
async def pack_siblings(
    item_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> CollectionListOut:
    """v0.23: sibling links for a pack member. Empty for singles."""
    pairs = await service.pack_siblings(session, item_id, user.id)
    if pairs is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Item not found")
    item_ids = [item.id for item, _ in pairs]
    tags = await service.tag_names_map(session, item_ids)
    counts = await completions_service.count_by_item(session, item_ids)
    household = await completions_service.household_summaries(session, item_ids)
    ratings = await service.ratings_map(session, user.id, item_ids)
    return CollectionListOut(
        items=[
            _assemble(
                item,
                puzzle,
                tags.get(item.id, []),
                counts.get(item.id, 0),
                household.get(item.id, []),
                ratings.get(item.id),
            )
            for item, puzzle in pairs
        ],
        total=len(pairs),
    )


@router.put(
    "/items/{item_id}/rating",
    response_model=RatingOut,
    summary="Set or clear the current member's enjoyment rating for a puzzle (1-5)",
)
async def set_item_rating(
    item_id: uuid.UUID,
    body: RatingUpdate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> RatingOut:
    """v0.16 personal rating. Per-member private: only ever the requester's
    own rating — nothing about other members is read or written here."""
    try:
        rating = await service.set_rating(session, user.id, item_id, body.rating)
    except service.ItemNotFound:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Item not found") from None
    return RatingOut(rating=rating)


@router.get(
    "/tags",
    response_model=list[TagOut],
    summary="List all tags in the current user's workspaces",
)
async def list_tags(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> list[TagOut]:
    return [TagOut.model_validate(tag) for tag in await service.list_tags(session, user.id)]


@router.get(
    "/duplicates",
    response_model=DuplicateListOut,
    summary="Collection items matching a puzzle about to be added (duplicate guard)",
)
async def find_duplicates(
    brand: str | None = None,
    title: str | None = None,
    barcode: str | None = None,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> DuplicateListOut:
    """v0.22 preflight for the add form: same brand+title (case-insensitive)
    or same barcode among the user's items, any status. The form turns a
    non-empty answer into "you already have this — open it or add anyway"."""
    pairs = await service.find_duplicates(
        session, user.id, brand=brand, title=title, barcode=barcode
    )
    return DuplicateListOut(
        items=[
            DuplicateOut(
                id=item.id,
                status=item.status,
                brand=puzzle.brand,
                title=puzzle.title,
                piece_count=puzzle.piece_count,
                pack_index=puzzle.pack_index,
                pack_size=puzzle.pack_size,
                pack_label=puzzle.pack_label,
            )
            for item, puzzle in pairs
        ]
    )


@router.get(
    "/suggestions",
    response_model=SuggestionsOut,
    summary="Values used before: tags, storage locations, and lender names",
)
async def collection_suggestions(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> SuggestionsOut:
    """v0.17 autocomplete source. Scoped to the user's workspaces (a shared
    catalog's vocabulary reaches every member); empty lists for a fresh
    account."""
    return SuggestionsOut(**await service.suggestions(session, user.id))


@router.get(
    "/export",
    summary="Export the collection as CSV or JSON",
    response_class=StreamingResponse,
)
async def export_collection(
    format: Literal["csv", "json"] = "csv",
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    rows = await service.export_rows(session, user.id)
    stamp = datetime.now(UTC).strftime("%Y%m%d")
    if format == "csv":
        buffer = io.StringIO()
        writer = csv.DictWriter(buffer, fieldnames=EXPORT_FIELDS)
        writer.writeheader()
        for row in rows:
            writer.writerow({**row, "tags": "; ".join(row["tags"])})
        return StreamingResponse(
            iter([buffer.getvalue()]),
            media_type="text/csv",
            headers={
                "Content-Disposition": f'attachment; filename="piecekeeper-collection-{stamp}.csv"'
            },
        )
    # JSON variant: same rows, attachment download.
    import json

    payload = json.dumps({"items": rows}, indent=2, default=str)
    return StreamingResponse(
        iter([payload]),
        media_type="application/json",
        headers={
            "Content-Disposition": f'attachment; filename="piecekeeper-collection-{stamp}.json"'
        },
    )


def _assemble(
    item: CollectionItem,
    puzzle,
    tag_names: list[str],
    completions_count: int,
    household: list[MemberCompletionOut] | None = None,
    your_rating: int | None = None,
) -> CollectionItemOut:
    return CollectionItemOut(
        id=item.id,
        workspace_id=item.workspace_id,
        status=item.status,
        storage_location=item.storage_location,
        missing_pieces=item.missing_pieces,
        your_rating=your_rating,
        borrower=item.borrower,
        lent_out_at=item.lent_out_at,
        completed_at=item.completed_at,
        notes=item.notes,
        created_at=item.created_at,
        updated_at=item.updated_at,
        tags=tag_names,
        puzzle=PuzzleOut.model_validate(puzzle),
        completions_count=completions_count,
        household=household or [],
    )


async def _item_out(
    session: AsyncSession, user_id: uuid.UUID, item: CollectionItem, puzzle
) -> CollectionItemOut:
    tags = await service.tag_names_map(session, [item.id])
    counts = await completions_service.count_by_item(session, [item.id])
    household = await completions_service.household_summaries(session, [item.id])
    ratings = await service.ratings_map(session, user_id, [item.id])
    return _assemble(
        item,
        puzzle,
        tags.get(item.id, []),
        counts.get(item.id, 0),
        household.get(item.id, []),
        ratings.get(item.id),
    )


@router.post(
    "/import/csv",
    response_model=ImportReportOut,
    summary="Import items from a CSV into your personal workspace",
)
async def import_collection_csv(
    file: Annotated[
        UploadFile, File(description="CSV (header row required; accepts the CSV export format)")
    ],
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> ImportReportOut:
    """v0.4.0 import. Headers are case-insensitive; required columns are
    brand, title, piece_count; every export column is accepted (unknown
    columns ignored). Barcode rows reuse existing catalog entries (the add
    pipeline's find-or-create). Row errors are reported, never fatal."""
    data = await file.read()
    if len(data) > service.IMPORT_MAX_BYTES:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="File too large")
    try:
        report = await service.import_csv(session, user.id, data)
    except service.ImportInvalid as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    return ImportReportOut(
        imported=report.imported,
        failed=report.failed,
        errors=[ImportRowErrorOut(row=e.row, reason=e.reason) for e in report.errors],
    )
