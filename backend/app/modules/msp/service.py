"""MySpeedPuzzling import (v0.15): link a personal access token, preview
the account's solve results, import them as completions.

Mapping rules (deliberate, kept visible in the preview UI):

- A result with a time becomes a completion tagged with the caller-chosen
  mode (default speed — MySpeedPuzzling is a speed-puzzling site); a result
  with no time (a relax solve) lands as an untimed casual completion.
- MySpeedPuzzling does not say which results were competitions, so the
  mode is chosen once per import, not inferred.
- Unfinished competition rounds (pieces placed when time ran out, relay
  totals) and rows without a date or piece count are not importable; the
  preview shows them greyed out with the reason.
- Puzzles are matched into the community catalog by (brand, title, pieces)
  exactly like a manual add; collection items are reused, not duplicated —
  an import only ever adds completions.
- The result's ``time_id`` is stored on the completion, so re-importing
  (re-running the preview later, a second household member importing the
  same account into another workspace...) is a no-op for the same user.
"""

from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, date, datetime

import httpx
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.events import bus
from app.modules.catalog import service as catalog_service
from app.modules.collection.models import (
    STATUS_COMPLETED,
    STATUS_TRADED_AWAY,
    STATUS_WISHLIST,
    CollectionItem,
)
from app.modules.collection.service import record_completed
from app.modules.completions.models import MODE_CASUAL, Completion
from app.modules.msp import client
from app.modules.msp.models import MspLink
from app.modules.msp.schemas import (
    MspImportIn,
    MspImportReportOut,
    MspPreviewOut,
    MspResultRowOut,
    MspSkippedRow,
    MspStatusOut,
)
from app.modules.workspace import service as workspace_service

RESULT_TYPES = ("solo", "duo", "team")
# MSP discipline -> PieceKeeper group size (a team's exact size is not in
# the result; 3 is the smallest team and group_size is a label, not a stat).
GROUP_SIZES = {"solo": 1, "duo": 2, "team": 3}


class NotLinked(Exception):
    """No MySpeedPuzzling token on file for this user."""


class WorkspaceNotAllowed(Exception):
    """The requested workspace is not one of the user's."""


class ImportConflict(Exception):
    """Another import of the same results landed first — reload the preview."""


@dataclass(frozen=True)
class MspResult:
    """One raw result, normalized enough for preview and import to share."""

    time_id: str
    result_type: str
    puzzle_name: str
    manufacturer_name: str
    pieces_count: int
    time_seconds: int | None
    finished_at: date | None
    date_precision: str
    comment: str | None
    team_name: str | None
    puzzle_image: str | None
    blocker: str | None  # None = importable


def _blocker(row: dict) -> str | None:
    """Why a result cannot become a completion, or None if it can."""
    if row.get("pieces_placed") is not None:
        return "unfinished competition round"
    if row.get("relay_total_seconds") is not None:
        return "relay total only — no single time"
    if client.finish_date(row.get("finished_at")) is None:
        return "no finish date"
    if not int(row.get("pieces_count") or 0):
        return "no piece count"
    if not str(row.get("puzzle_name") or "").strip():
        return "no puzzle name"
    return None


async def _load_results(token: str, transport: httpx.AsyncBaseTransport | None) -> list[MspResult]:
    """Fetch all three disciplines and normalize; newest solves first."""
    rows: list[MspResult] = []
    for result_type in RESULT_TYPES:
        for row in await client.fetch_results(token, result_type, transport):
            finished = client.finish_date(row.get("finished_at"))
            rows.append(
                MspResult(
                    time_id=str(row.get("time_id") or ""),
                    result_type=result_type,
                    puzzle_name=str(row.get("puzzle_name") or "").strip(),
                    manufacturer_name=str(row.get("manufacturer_name") or "").strip(),
                    pieces_count=int(row.get("pieces_count") or 0),
                    time_seconds=(
                        int(row["time_seconds"]) if row.get("time_seconds") is not None else None
                    ),
                    finished_at=finished,
                    date_precision=str(row.get("date_precision") or "day"),
                    comment=(str(row["comment"]).strip() or None) if row.get("comment") else None,
                    team_name=(str(row["team_name"]).strip() or None)
                    if row.get("team_name")
                    else None,
                    puzzle_image=(str(row["puzzle_image"]) if row.get("puzzle_image") else None),
                    blocker=_blocker(row),
                )
            )
    rows.sort(key=lambda r: (r.finished_at or date.min, r.puzzle_name), reverse=True)
    return rows


async def _require_link(session: AsyncSession, user_id: uuid.UUID) -> MspLink:
    link = (
        await session.execute(select(MspLink).where(MspLink.user_id == user_id))
    ).scalar_one_or_none()
    if link is None:
        raise NotLinked()
    return link


async def _resolve_workspace(
    session: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID | None
) -> uuid.UUID:
    """The import target: a workspace of the caller's, or their personal one."""
    if workspace_id is None:
        workspace = await workspace_service.ensure_personal_workspace(session, user_id, "puzzler")
        return workspace.id
    if workspace_id not in await workspace_service.list_workspace_ids(session, user_id):
        raise WorkspaceNotAllowed()
    return workspace_id


def _mask(token: str) -> str:
    return f"{token[:8]}…{token[-4:]}" if len(token) > 12 else "…"


async def _imported_time_ids(
    session: AsyncSession, user_id: uuid.UUID, time_ids: list[str]
) -> set[str]:
    if not time_ids:
        return set()
    stmt = select(Completion.msp_time_id).where(
        Completion.user_id == user_id, Completion.msp_time_id.in_(time_ids)
    )
    return {str(value) for value in (await session.execute(stmt)).scalars().all()}


async def _imported_count(session: AsyncSession, user_id: uuid.UUID) -> int:
    stmt = select(Completion.id).where(
        Completion.user_id == user_id, Completion.msp_time_id.is_not(None)
    )
    return len((await session.execute(stmt)).scalars().all())


# ---- Link management ---------------------------------------------------------


async def link_status(session: AsyncSession, user_id: uuid.UUID) -> MspStatusOut:
    link = (
        await session.execute(select(MspLink).where(MspLink.user_id == user_id))
    ).scalar_one_or_none()
    # Imported completions keep their provenance after an unlink, so the
    # count is reported either way.
    imported = await _imported_count(session, user_id)
    if link is None:
        return MspStatusOut(linked=False, imported_completions=imported)
    return MspStatusOut(
        linked=True,
        token_masked=_mask(link.token),
        account_name=link.account_name,
        imported_completions=imported,
        last_import_at=link.last_import_at,
    )


async def save_token(
    session: AsyncSession,
    user_id: uuid.UUID,
    token: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> MspStatusOut:
    """Validate the token against /me (rejected tokens are not stored) and
    upsert the link. The account label is the MSP name, else the code."""
    me = await client.fetch_me(token, transport)
    account = str(me.get("name") or me.get("code") or "").strip() or None
    link = await _require_link_or_none(session, user_id)
    if link is None:
        link = MspLink(user_id=user_id, token=token, account_name=account)
        session.add(link)
    else:
        link.token = token
        link.account_name = account
    await session.commit()
    return await link_status(session, user_id)


async def _require_link_or_none(session: AsyncSession, user_id: uuid.UUID) -> MspLink | None:
    return (
        await session.execute(select(MspLink).where(MspLink.user_id == user_id))
    ).scalar_one_or_none()


async def delete_token(session: AsyncSession, user_id: uuid.UUID) -> None:
    """Unlink the account. Imported completions keep their provenance."""
    link = await _require_link_or_none(session, user_id)
    if link is not None:
        await session.delete(link)
        await session.commit()


# ---- Preview and import -----------------------------------------------------


async def preview_results(
    session: AsyncSession,
    user_id: uuid.UUID,
    workspace_id: uuid.UUID | None,
    transport: httpx.AsyncBaseTransport | None = None,
) -> MspPreviewOut:
    """Everything about to be imported, without writing anything."""
    link = await _require_link(session, user_id)
    target_workspace = await _resolve_workspace(session, user_id, workspace_id)
    image_base = await client.fetch_image_base(link.token, transport)
    results = await _load_results(link.token, transport)
    time_ids = [r.time_id for r in results if r.time_id]
    imported = await _imported_time_ids(session, user_id, time_ids)

    # Which puzzles already exist in the catalog (read-only match) and have
    # an item in the target workspace — "already in your collection".
    puzzle_by_details: dict[tuple[str, str, int], uuid.UUID | None] = {}
    in_collection_ids: set[uuid.UUID] = set()
    for brand, title, pieces in {
        (r.manufacturer_name, r.puzzle_name, r.pieces_count)
        for r in results
        if r.blocker is None and r.manufacturer_name and r.puzzle_name
    }:
        puzzle = await catalog_service.find_puzzle(
            session, brand=brand, title=title, piece_count=pieces
        )
        puzzle_by_details[(brand, title, pieces)] = puzzle.id if puzzle else None
        if puzzle is None:
            continue
        item = (
            await session.execute(
                select(CollectionItem.id)
                .where(
                    CollectionItem.workspace_id == target_workspace,
                    CollectionItem.puzzle_id == puzzle.id,
                )
                .limit(1)
            )
        ).scalar_one_or_none()
        if item is not None:
            in_collection_ids.add(puzzle.id)

    rows: list[MspResultRowOut] = []
    for result in results:
        puzzle_id = puzzle_by_details.get(
            (result.manufacturer_name, result.puzzle_name, result.pieces_count)
        )
        rows.append(
            MspResultRowOut(
                time_id=result.time_id,
                type=result.result_type,  # type: ignore[arg-type]
                puzzle_name=result.puzzle_name,
                manufacturer_name=result.manufacturer_name,
                pieces_count=result.pieces_count,
                time_seconds=result.time_seconds,
                finished_at=result.finished_at,
                date_precision=result.date_precision,
                comment=result.comment,
                team_name=result.team_name,
                image_url=client.public_image_url(image_base, result.puzzle_image),
                importable=result.blocker is None,
                reason=result.blocker,
                already_imported=result.time_id in imported,
                in_collection=puzzle_id is not None and puzzle_id in in_collection_ids,
            )
        )
    importable = sum(1 for r in rows if r.importable and not r.already_imported)
    already = sum(1 for r in rows if r.already_imported)
    return MspPreviewOut(
        account_name=link.account_name,
        workspace_id=target_workspace,
        rows=rows,
        total=len(rows),
        importable=importable,
        already_imported=already,
        skipped=len(rows) - importable - already,
    )


async def import_results(
    session: AsyncSession,
    user_id: uuid.UUID,
    payload: MspImportIn,
    transport: httpx.AsyncBaseTransport | None = None,
) -> MspImportReportOut:
    """Import the requested results as completions (one transaction).

    Everything is re-fetched from MySpeedPuzzling — the request names only
    time_ids — and each row passes the same importability rules the preview
    showed. A result already imported (by this user) counts as skipped, so
    re-running an import is a no-op.
    """
    link = await _require_link(session, user_id)
    target_workspace = await _resolve_workspace(session, user_id, payload.workspace_id)
    image_base = await client.fetch_image_base(link.token, transport)
    results = {r.time_id: r for r in await _load_results(link.token, transport) if r.time_id}

    requested = list(dict.fromkeys(payload.time_ids))
    imported_now = await _imported_time_ids(session, user_id, requested)

    report = MspImportReportOut(
        imported=0,
        skipped_already_imported=0,
        created_puzzles=0,
        created_items=0,
        skipped=[],
    )
    events: list[dict[str, object]] = []
    # puzzle.id -> (usable, item): an item in the target workspace, or a
    # wishlist/traded-away copy that cannot carry completions.
    items_by_puzzle: dict[uuid.UUID, tuple[bool, CollectionItem]] = {}

    for time_id in requested:
        result = results.get(time_id)
        if result is None:
            report.skipped.append(MspSkippedRow(time_id=time_id, reason="not in your results"))
            continue
        if result.blocker is not None:
            report.skipped.append(MspSkippedRow(time_id=time_id, reason=result.blocker))
            continue
        if time_id in imported_now:
            report.skipped_already_imported += 1
            continue

        puzzle, puzzle_created = await catalog_service.find_or_create_puzzle(
            session,
            brand=result.manufacturer_name,
            title=result.puzzle_name,
            piece_count=result.pieces_count,
            source="myspeedpuzzling",
            image_url=client.public_image_url(image_base, result.puzzle_image),
            contributing_workspace_id=target_workspace,
        )
        if puzzle_created:
            report.created_puzzles += 1

        if puzzle.id not in items_by_puzzle:
            row = (
                (
                    await session.execute(
                        select(CollectionItem)
                        .where(
                            CollectionItem.workspace_id == target_workspace,
                            CollectionItem.puzzle_id == puzzle.id,
                        )
                        .order_by(CollectionItem.created_at)
                        .limit(1)
                    )
                )
                .scalars()
                .first()
            )
            if row is None:
                # No copy in this collection yet: solving it means owning it.
                item = CollectionItem(
                    workspace_id=target_workspace,
                    puzzle_id=puzzle.id,
                    status=STATUS_COMPLETED,
                )
                # v0.24: the result's date feeds the permanent record.
                record_completed(item, result.finished_at)
                session.add(item)
                await session.flush()
                items_by_puzzle[puzzle.id] = (True, item)
                report.created_items += 1
            elif row.status in (STATUS_WISHLIST, STATUS_TRADED_AWAY):
                items_by_puzzle[puzzle.id] = (False, row)
            else:
                items_by_puzzle[puzzle.id] = (True, row)

        usable, item = items_by_puzzle[puzzle.id]
        if not usable:
            # The existing item cannot carry completions (wishlist / traded).
            report.skipped.append(
                MspSkippedRow(time_id=time_id, reason="puzzle is on a wishlist or traded away")
            )
            continue

        notes = result.comment
        if result.team_name:
            team = f"team: {result.team_name}"
            notes = f"{notes} — {team}" if notes else team

        completion = Completion(
            item_id=item.id,
            user_id=user_id,
            finished_at=result.finished_at or date.today(),
            active_seconds=result.time_seconds or 0,
            mode=payload.mode if result.time_seconds is not None else MODE_CASUAL,
            group_size=GROUP_SIZES.get(result.result_type, 1),
            notes=notes,
            msp_time_id=time_id,
        )
        # v0.24: the permanent record takes the solve date (earliest wins).
        record_completed(item, completion.finished_at)
        session.add(completion)
        await session.flush()
        report.imported += 1
        events.append(
            {
                "completion_id": str(completion.id),
                "item_id": str(item.id),
                "workspace_id": str(target_workspace),
                "user_id": str(user_id),
                "piece_count": puzzle.piece_count,
                "active_seconds": completion.active_seconds,
                "mode": completion.mode,
            }
        )

    link.last_import_at = datetime.now(UTC)
    try:
        await session.commit()
    except IntegrityError as exc:
        await session.rollback()
        raise ImportConflict() from exc
    for event in events:
        await bus.publish("completion.logged", event)
    return report
