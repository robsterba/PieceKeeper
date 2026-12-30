import uuid
from datetime import UTC, date, datetime, timedelta

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.admin.schemas import (
    AdminOverviewOut,
    AdminShareOut,
    AdminUserDetail,
    AdminUserMembership,
    AdminUserOut,
    AdminUserPage,
    AdminUserUpdate,
    OverviewTopPuzzle,
)
from app.modules.auth.models import User
from app.modules.catalog.models import CatalogFlag, Puzzle
from app.modules.collection.models import CollectionItem
from app.modules.completions.models import Completion
from app.modules.sharing.models import ShareLink
from app.modules.workspace.models import Membership, Workspace


async def list_users(
    session: AsyncSession, q: str | None = None, *, limit: int = 50, offset: int = 0
) -> AdminUserPage:
    """Accounts one page at a time, oldest first — the instance owner
    anchored at the top of the first page. An optional email substring
    narrows both the page and the total."""
    stmt = select(User).order_by(User.created_at.asc())
    count_stmt = select(func.count()).select_from(User)
    if q:
        # fastapi-users types email as a plain str on the model (same story
        # as is_superuser), so mypy needs the targeted ignore.
        narrowed = f"%{q.strip()}%"
        stmt = stmt.where(User.email.ilike(narrowed))  # type: ignore[attr-defined]
        count_stmt = count_stmt.where(User.email.ilike(narrowed))  # type: ignore[attr-defined]
    total = (await session.execute(count_stmt)).scalar_one()
    users = (await session.execute(stmt.limit(limit).offset(offset))).scalars().all()
    return AdminUserPage(items=[_out(user) for user in users], total=total)


async def user_detail(session: AsyncSession, user_id: uuid.UUID) -> AdminUserDetail:
    """The accounts drill-down: memberships with workspace names and roles,
    plus aggregate activity counts. Identities only in the superuser
    surface; counts only, never another member's private data."""
    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="USER_NOT_FOUND")

    memberships = (
        await session.execute(
            select(Workspace, Membership)
            .join(Membership, Membership.workspace_id == Workspace.id)
            .where(Membership.user_id == user_id)
            .order_by(Workspace.name.asc())
        )
    ).all()
    items = (
        await session.execute(
            select(func.count())
            .select_from(CollectionItem)
            .join(Membership, Membership.workspace_id == CollectionItem.workspace_id)
            .where(Membership.user_id == user_id)
        )
    ).scalar_one()
    completions = (
        await session.execute(
            select(func.count()).select_from(Completion).where(Completion.user_id == user_id)
        )
    ).scalar_one()

    return AdminUserDetail(
        **_out(user).model_dump(),
        memberships=[
            AdminUserMembership(
                workspace_id=workspace.id,
                workspace_name=workspace.name,
                role=membership.role,
                is_personal=workspace.is_personal,
            )
            for workspace, membership in memberships
        ],
        items=items,
        completions=completions,
    )


async def update_account(
    session: AsyncSession, actor_id: uuid.UUID, target_id: uuid.UUID, body: AdminUserUpdate
) -> AdminUserOut:
    """Promote/demote, deactivate/reactivate, or fix a display name. The
    guards keep the instance sane: the last superuser cannot be demoted or
    deactivated, nobody changes their own admin flag, and nobody
    deactivates themselves. Deactivation revokes every live session — the
    account dies at once, not at the next token expiry."""
    target = await session.get(User, target_id)
    if target is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="USER_NOT_FOUND")

    if body.is_superuser is not None and body.is_superuser != target.is_superuser:
        await _guard_superuser_change(session, actor_id, target)
        target.is_superuser = body.is_superuser

    if body.is_active is not None and body.is_active != target.is_active:
        if body.is_active is False:
            # A deactivated superuser cannot administer anything: the same
            # last-admin guard covers deactivation.
            await _guard_last_superuser(session, target)
            if target.id == actor_id:
                raise HTTPException(status.HTTP_403_FORBIDDEN, detail="ADMIN_SELF_DEACTIVATION")
            target.is_active = False
            from app.modules.auth import service as auth_service

            await auth_service.revoke_all_refresh_tokens(session, target.id)
        else:
            target.is_active = True

    if body.display_name is not None:
        target.display_name = body.display_name

    await session.commit()
    await session.refresh(target)
    return _out(target)


async def _guard_last_superuser(session: AsyncSession, target: User) -> None:
    superuser_count = (
        await session.execute(
            # fastapi-users types is_superuser as a plain bool (see the
            # id redeclaration story in the User model), so mypy needs a
            # targeted ignore for the column expression.
            select(func.count()).select_from(User).where(User.is_superuser.is_(True))  # type: ignore[attr-defined]
        )
    ).scalar_one()
    if target.is_superuser and superuser_count <= 1:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="ADMIN_LAST_SUPERUSER")


async def _guard_superuser_change(session: AsyncSession, actor_id: uuid.UUID, target: User) -> None:
    if target.is_superuser:
        await _guard_last_superuser(session, target)
    if target.id == actor_id:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="ADMIN_SELF_MODIFICATION")


def _out(user: User) -> AdminUserOut:
    return AdminUserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        is_superuser=user.is_superuser,
        is_active=user.is_active,
        created_at=user.created_at,
    )


async def list_shares(session: AsyncSession) -> list[AdminShareOut]:
    """Every share link, live ones first, newest first within each group.
    Identity data (owner email, workspace name) is superuser-only — this
    is the admin surface for public read-only exposure."""
    stmt = (
        select(ShareLink, Workspace, User)
        .join(Workspace, Workspace.id == ShareLink.workspace_id)
        .outerjoin(User, User.id == ShareLink.created_by)
        .order_by(ShareLink.revoked_at.isnot(None), ShareLink.created_at.desc())
    )
    rows = (await session.execute(stmt)).all()
    return [
        AdminShareOut(
            id=share.id,
            kind=share.kind,
            workspace_id=workspace.id,
            workspace_name=workspace.name,
            owner_email=owner.email if owner else None,
            created_at=share.created_at,
            revoked_at=share.revoked_at,
        )
        for share, workspace, owner in rows
    ]


async def revoke_share(session: AsyncSession, share_id: uuid.UUID) -> AdminShareOut:
    """Admin kill switch for any share link, no ownership required — a
    public read-only surface is the instance owner's responsibility.
    Idempotent: revoking an already-revoked link is a no-op."""
    share = await session.get(ShareLink, share_id)
    if share is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="SHARE_NOT_FOUND")
    if share.revoked_at is None:
        share.revoked_at = datetime.now(UTC)
        await session.commit()
    out = (
        await session.execute(
            select(ShareLink, Workspace, User)
            .join(Workspace, Workspace.id == ShareLink.workspace_id)
            .outerjoin(User, User.id == ShareLink.created_by)
            .where(ShareLink.id == share_id)
        )
    ).one()
    return _share_out(*out)


def _share_out(share: ShareLink, workspace: Workspace, owner: User | None) -> AdminShareOut:
    return AdminShareOut(
        id=share.id,
        kind=share.kind,
        workspace_id=workspace.id,
        workspace_name=workspace.name,
        owner_email=owner.email if owner else None,
        created_at=share.created_at,
        revoked_at=share.revoked_at,
    )


async def _count(session: AsyncSession, stmt) -> int:
    return (await session.execute(stmt)).scalar_one()


async def overview(session: AsyncSession) -> AdminOverviewOut:
    """Instance-wide aggregates for the admin Overview card. Counts only —
    member identities and times stay private by design."""
    puzzles = await _count(session, select(func.count()).select_from(Puzzle))
    puzzles_verified = await _count(
        session, select(func.count()).select_from(Puzzle).where(Puzzle.verified.is_(True))
    )
    open_flags = await _count(session, select(func.count()).select_from(CatalogFlag))
    accounts = await _count(session, select(func.count()).select_from(User))
    accounts_active = await _count(
        # fastapi-users types is_active as a plain bool (same story as
        # is_superuser in set_superuser), so mypy needs the targeted ignore.
        session,
        select(func.count()).select_from(User).where(User.is_active.is_(True)),  # type: ignore[attr-defined]
    )
    workspaces = await _count(session, select(func.count()).select_from(Workspace))
    items = await _count(session, select(func.count()).select_from(CollectionItem))
    completions = await _count(session, select(func.count()).select_from(Completion))
    completions_30d = await _count(
        session,
        select(func.count())
        .select_from(Completion)
        .where(Completion.finished_at >= date.today() - timedelta(days=30)),
    )
    active_shares = await _count(
        session,
        select(func.count()).select_from(ShareLink).where(ShareLink.revoked_at.is_(None)),
    )

    return AdminOverviewOut(
        puzzles=puzzles,
        puzzles_verified=puzzles_verified,
        puzzles_unverified=puzzles - puzzles_verified,
        open_flags=open_flags,
        accounts=accounts,
        accounts_active=accounts_active,
        workspaces=workspaces,
        items=items,
        completions=completions,
        completions_last_30_days=completions_30d,
        active_shares=active_shares,
        top_completed=await _top_puzzles(session, by="completions"),
        top_owned=await _top_puzzles(session, by="items"),
    )


async def _top_puzzles(session: AsyncSession, *, by: str) -> list[OverviewTopPuzzle]:
    """Top-10 catalog entries by how many completions members logged (or by
    how many items reference them). Inner joins drop the zero-count tail."""
    count_col = func.count(Completion.id) if by == "completions" else func.count(CollectionItem.id)
    stmt = select(
        Puzzle.id,
        Puzzle.brand,
        Puzzle.title,
        Puzzle.piece_count,
        count_col.label("count"),
    ).select_from(Puzzle)
    if by == "completions":
        stmt = stmt.join(CollectionItem, CollectionItem.puzzle_id == Puzzle.id).join(
            Completion, Completion.item_id == CollectionItem.id
        )
    else:
        stmt = stmt.join(CollectionItem, CollectionItem.puzzle_id == Puzzle.id)
    stmt = stmt.group_by(Puzzle.id).order_by(count_col.desc(), Puzzle.title.asc()).limit(10)
    rows = (await session.execute(stmt)).all()
    return [
        OverviewTopPuzzle(
            puzzle_id=row[0],
            brand=row[1],
            title=row[2],
            piece_count=row[3],
            count=row[4],
        )
        for row in rows
    ]
