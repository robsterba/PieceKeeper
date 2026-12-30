import uuid
from typing import Annotated

from fastapi import (
    APIRouter,
    Depends,
    File,
    HTTPException,
    Query,
    Response,
    UploadFile,
    status,
)
from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.auth.deps import current_superuser, current_user
from app.modules.auth.models import User
from app.modules.catalog import service
from app.modules.catalog.models import Puzzle
from app.modules.catalog.schemas import (
    DuplicateGroupOut,
    FlagCreate,
    FlagListOut,
    FlagOut,
    LookupOut,
    MergeIn,
    PuzzleCollectionOut,
    PuzzleCorrectIn,
    PuzzleOut,
    PuzzleSearchOut,
    PuzzleStatsOut,
)

router = APIRouter(prefix="/catalog", tags=["catalog"])

# Public (no auth) media route: share pages render box images logged-out,
# so they cannot require bearer or expiring-signature access.
media_router = APIRouter(tags=["catalog"])


@router.get(
    "/puzzles",
    response_model=PuzzleSearchOut,
    summary="Search the puzzle catalog (title, brand, artist, or exact barcode); "
    "an empty query lists the most recent entries. Paginated with a total "
    "under the current filter; verified=null means both.",
)
async def search_puzzles(
    q: str | None = None,
    barcode: str | None = None,
    verified: bool | None = None,
    source: str | None = Query(
        None, description="Filter by provenance: user, provider, myspeedpuzzling"
    ),
    limit: int = Query(20, ge=1, le=100),
    offset: int = Query(0, ge=0),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleSearchOut:
    conditions = []
    if barcode:
        conditions.append(Puzzle.barcode == service.normalize_barcode(barcode))
    elif q:
        like = f"%{q.strip()}%"
        conditions.append(
            or_(
                Puzzle.brand.ilike(like),
                Puzzle.title.ilike(like),
                Puzzle.artist.ilike(like),
            )
        )
    # v0.11.0: the admin triage view defaults to unverified entries; the
    # total answers "how many are left" without fetching every row.
    if verified is not None:
        conditions.append(Puzzle.verified == verified)
    # v1.1 catalog browse: provenance filter (user entries vs provider-
    # enriched vs imported) — the shared catalog's growth story at a glance.
    if source is not None:
        conditions.append(Puzzle.source == source)
    count_stmt = select(func.count()).select_from(Puzzle)
    page_stmt = select(Puzzle)
    if conditions:
        count_stmt = count_stmt.where(*conditions)
        page_stmt = page_stmt.where(*conditions)
    total = (await session.execute(count_stmt)).scalar_one()
    # v0.2.0: no query = browse mode (recent first) so the catalog management
    # view has a default listing; search matches stay title-ordered.
    if q or barcode:
        page_stmt = page_stmt.order_by(Puzzle.title.asc())
    else:
        page_stmt = page_stmt.order_by(Puzzle.created_at.desc(), Puzzle.id.desc())
    page_stmt = page_stmt.limit(limit).offset(offset)
    items = (await session.execute(page_stmt)).scalars().all()
    return PuzzleSearchOut(items=[PuzzleOut.model_validate(p) for p in items], total=total)


@router.get(
    "/puzzles/{puzzle_id}",
    response_model=PuzzleOut,
    summary="Get one catalog puzzle",
)
async def get_puzzle(
    puzzle_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleOut:
    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    return PuzzleOut.model_validate(puzzle)


@router.get(
    "/puzzles/{puzzle_id}/collections",
    response_model=list[PuzzleCollectionOut],
    summary="Which collections (workspaces) hold items for one entry (superuser)",
)
async def puzzle_collections(
    puzzle_id: uuid.UUID,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> list[PuzzleCollectionOut]:
    """v0.11.0 catalog management: when an admin edits a shared entry it
    helps to see the blast radius — every collection that references it and
    how many items hang off it. Superuser-only: workspace names are other
    users' data."""
    from app.modules.collection.models import CollectionItem
    from app.modules.workspace.models import Workspace

    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    stmt = (
        select(
            Workspace.id,
            Workspace.name,
            Workspace.is_personal,
            func.count(CollectionItem.id),
        )
        .join(CollectionItem, CollectionItem.workspace_id == Workspace.id)
        .where(CollectionItem.puzzle_id == puzzle_id)
        .group_by(Workspace.id, Workspace.name, Workspace.is_personal)
        .order_by(func.count(CollectionItem.id).desc(), Workspace.name.asc())
    )
    rows = (await session.execute(stmt)).all()
    return [
        PuzzleCollectionOut(
            workspace_id=row[0],
            workspace_name=row[1],
            is_personal=row[2],
            item_count=row[3],
        )
        for row in rows
    ]


@router.get(
    "/puzzles/{puzzle_id}/stats",
    response_model=PuzzleStatsOut,
    summary="App-wide counts for one catalog entry: collections holding it, "
    "items, completions, and distinct solvers",
)
async def puzzle_stats(
    puzzle_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleStatsOut:
    """v1.1 community catalog browse: aggregate facts for every member —
    how many collections hold the entry and how many members have completed
    it app-wide. Counts only; who and how fast stays private (the
    per-workspace usage list above is the superuser surface)."""
    from app.modules.collection.models import CollectionItem
    from app.modules.completions.models import Completion

    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")

    items_stmt = select(
        func.count(CollectionItem.id),
        func.count(func.distinct(CollectionItem.workspace_id)),
    ).where(CollectionItem.puzzle_id == puzzle_id)
    item_count, collection_count = (await session.execute(items_stmt)).one()

    completions_stmt = (
        select(
            func.count(Completion.id),
            func.count(func.distinct(Completion.user_id)),
        )
        .join(CollectionItem, Completion.item_id == CollectionItem.id)
        .where(CollectionItem.puzzle_id == puzzle_id)
    )
    completion_count, solver_count = (await session.execute(completions_stmt)).one()

    return PuzzleStatsOut(
        collections=collection_count,
        items=item_count,
        completions=completion_count,
        solvers=solver_count,
    )


@router.get(
    "/lookup",
    response_model=LookupOut,
    summary="Resolve a scanned barcode (catalog -> community -> async providers)",
)
async def lookup_barcode(
    barcode: str = Query(min_length=1, max_length=64),
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> LookupOut:
    """Synchronous local lookup; a miss with providers configured defers the
    slow provider calls to the worker so the API stays fast (plan §6)."""
    from app.core.tasks import defer
    from app.modules.catalog import service

    outcome = await service.lookup_barcode(session, barcode)
    if outcome.should_enrich:
        await defer(service.ENRICH_TASK, barcode=outcome.barcode)
    return LookupOut(
        status="found" if outcome.puzzle is not None else "not_found",
        puzzle=PuzzleOut.model_validate(outcome.puzzle) if outcome.puzzle else None,
        source=outcome.source,
        confidence=outcome.confidence,
    )


@router.patch(
    "/puzzles/{puzzle_id}",
    response_model=PuzzleOut,
    summary="Correct a catalog entry (unverified for everyone; any entry for superusers)",
)
async def correct_puzzle(
    puzzle_id: uuid.UUID,
    body: PuzzleCorrectIn,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleOut:
    """Unverified entries: the contributor's own edit stays unverified;
    anyone else's correction verifies the entry (they have the box in hand).
    Verified entries are immutable for regular users — flag them instead
    (409) — but a superuser may edit them (v0.2.0 catalog management);
    the entry stays verified."""
    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    try:
        puzzle = await service.correct_puzzle(
            session,
            puzzle,
            user.id,
            body.model_dump(exclude_unset=True),
            as_superuser=user.is_superuser,
        )
    except service.CatalogStateError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except service.ContributionRightsError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    return PuzzleOut.model_validate(puzzle)


@router.post(
    "/puzzles/{puzzle_id}/confirm",
    response_model=PuzzleOut,
    status_code=status.HTTP_200_OK,
    summary="Confirm a community entry from a scan (scan-to-verify, plan §6)",
)
async def confirm_puzzle(
    puzzle_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleOut:
    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    try:
        puzzle = await service.confirm_puzzle(
            session, puzzle, user.id, is_superuser=user.is_superuser
        )
    except service.CatalogStateError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except service.ContributionRightsError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    return PuzzleOut.model_validate(puzzle)


@router.post(
    "/puzzles/{puzzle_id}/flags",
    response_model=FlagOut,
    status_code=status.HTTP_201_CREATED,
    summary="Flag a catalog entry for moderation",
)
async def flag_puzzle(
    puzzle_id: uuid.UUID,
    body: FlagCreate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> FlagOut:
    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    try:
        flag = await service.flag_puzzle(session, puzzle, user.id, body.reason)
    except service.DuplicateFlagError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    return FlagOut.model_validate(flag)


@router.get(
    "/flags",
    response_model=list[FlagListOut],
    summary="Open moderation flags with their puzzles (superuser)",
)
async def list_flags(
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> list[FlagListOut]:
    return [
        FlagListOut(flag=FlagOut.model_validate(flag), puzzle=PuzzleOut.model_validate(puzzle))
        for flag, puzzle in await service.list_flags(session)
    ]


@router.delete(
    "/flags/{flag_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Dismiss a moderation flag (superuser)",
)
async def dismiss_flag(
    flag_id: uuid.UUID,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> None:
    if not await service.dismiss_flag(session, flag_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Flag not found")


@router.get(
    "/duplicates",
    response_model=list[DuplicateGroupOut],
    summary="Duplicate catalog entries (superuser merge tooling)",
)
async def list_duplicates(
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> list[DuplicateGroupOut]:
    return [
        DuplicateGroupOut(
            brand=group.brand,
            title=group.title,
            piece_count=group.piece_count,
            puzzles=[PuzzleOut.model_validate(p) for p in group.puzzles],
        )
        for group in await service.duplicate_groups(session)
    ]


@router.post(
    "/puzzles/{puzzle_id}/merge",
    response_model=PuzzleOut,
    summary="Merge a duplicate catalog entry into another (superuser)",
)
async def merge_puzzle(
    puzzle_id: uuid.UUID,
    body: MergeIn,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> PuzzleOut:
    try:
        target = await service.merge_puzzle(session, puzzle_id, body.into)
    except service.MergeTargetError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return PuzzleOut.model_validate(target)


@router.post(
    "/puzzles/{puzzle_id}/image",
    response_model=PuzzleOut,
    summary="Upload a catalog entry's box image (EXIF stripped; re-upload replaces)",
)
async def upload_puzzle_image(
    puzzle_id: uuid.UUID,
    file: Annotated[UploadFile, File(description="Image upload (jpeg/png/webp/heic)")],
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleOut:
    """v0.4.0 box images. Same trust model as corrections (v0.2.0): a
    superuser may set any entry's image — verified included, provenance
    untouched — and the contributing workspace may set their own unverified
    entry's image. An image never verifies an entry (not identity data)."""
    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    try:
        puzzle = await service.set_puzzle_image(
            session,
            puzzle,
            user.id,
            await file.read(),
            as_superuser=user.is_superuser,
        )
    except service.CatalogStateError as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    except service.ContributionRightsError as exc:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except service.ImageTooLarge:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Image too large"
        ) from None
    except service.ImageInvalid:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Upload is not a decodable image"
        ) from None
    return PuzzleOut.model_validate(puzzle)


@router.post(
    "/puzzles/{puzzle_id}/mirror-image",
    response_model=PuzzleOut,
    summary="Mirror the entry's external image URL into local storage",
)
async def mirror_puzzle_image(
    puzzle_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> PuzzleOut:
    """v0.10.2: entries added by URL keep the store's CDN image URL, which
    tracking protection (Firefox ETP, uBlock, Safari ITP) blocks for many
    users. Mirroring rehosts the bytes same-origin; any authenticated user
    may trigger it — infrastructure, not a metadata change (the service
    docstring records why the correction rights model does not apply)."""
    puzzle = await service.get_puzzle(session, puzzle_id)
    if puzzle is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Puzzle not found")
    try:
        puzzle = await service.mirror_puzzle_image(session, puzzle)
    except service.NothingToMirror:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="No external image URL to mirror"
        ) from None
    except service.ImageUnavailable:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Image could not be fetched"
        ) from None
    except service.ImageTooLarge:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, detail="Image too large"
        ) from None
    except service.ImageInvalid:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY, detail="Image is not decodable"
        ) from None
    return PuzzleOut.model_validate(puzzle)


@media_router.get(
    "/media/catalog/{puzzle_id}",
    response_class=Response,
    summary="Serve a catalog entry's box image (public: share pages render it logged-out)",
)
async def serve_puzzle_image(puzzle_id: uuid.UUID) -> Response:
    data = await service.read_puzzle_image(puzzle_id)
    if data is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Image not found")
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )
