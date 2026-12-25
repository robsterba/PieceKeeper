import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.auth.deps import current_user
from app.modules.auth.models import User
from app.modules.workspace import service
from app.modules.workspace.models import Invite
from app.modules.workspace.schemas import (
    InviteCreate,
    InviteCreated,
    InviteOut,
    MemberOut,
    MembershipMeUpdate,
    WorkspaceCreate,
    WorkspaceOut,
)

router = APIRouter(tags=["workspaces"])


@router.get(
    "/workspaces",
    response_model=list[WorkspaceOut],
    summary="List the current user's workspaces (with role and member count)",
)
async def list_my_workspaces(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> list[WorkspaceOut]:
    await service.ensure_personal_workspace(session, user.id, user.email.split("@", 1)[0])
    rows = await service.list_workspaces(session, user.id)
    memberships = {
        membership.workspace_id: membership
        for membership in (await service.list_memberships(session, user.id))
    }
    return [
        WorkspaceOut(
            id=workspace.id,
            name=workspace.name,
            # Viewer-relative: "my personal workspace", not one I was invited into.
            is_personal=workspace.is_personal and workspace.created_by == user.id,
            created_at=workspace.created_at,
            role=role,
            member_count=member_count,
            share_stats=memberships[workspace.id].share_stats,
            is_shared=not workspace.is_personal,
        )
        for workspace, role, member_count in rows
    ]


@router.post(
    "/workspaces",
    response_model=WorkspaceOut,
    status_code=status.HTTP_201_CREATED,
    summary="Create a shared workspace (household): one collection, per-member completions",
)
async def create_workspace(
    body: WorkspaceCreate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> WorkspaceOut:
    workspace = await service.create_workspace(
        session, body.name.strip(), user.id, is_personal=False
    )
    return WorkspaceOut(
        id=workspace.id,
        name=workspace.name,
        is_personal=False,
        created_at=workspace.created_at,
        role="owner",
        member_count=1,
        share_stats=False,
        is_shared=True,
    )


@router.get(
    "/workspaces/{workspace_id}/members",
    response_model=list[MemberOut],
    summary="List the members of a workspace you belong to",
)
async def list_members(
    workspace_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> list[MemberOut]:
    if await service.get_membership_role(session, workspace_id, user.id) is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Workspace not found")
    return [
        MemberOut(
            user_id=member_user.id,
            display_name=service.member_label(member_user),
            email=member_user.email,
            role=membership.role,
            share_stats=membership.share_stats,
            color=member_user.color,
        )
        for membership, member_user in await service.list_members(session, workspace_id)
    ]


@router.post(
    "/invites/{token}/accept",
    response_model=WorkspaceOut,
    summary="Join a workspace via an invite token (existing users)",
)
async def accept_invite(
    token: str,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> WorkspaceOut:
    """The household join flow. New users keep registering with the invite
    token (same validation, same membership); this endpoint covers users who
    already have an account."""
    try:
        membership = await service.accept_invite(session, token, user.id)
    except service.InviteInvalid:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="Invite not found, used, or expired"
        ) from None
    except service.AlreadyMember:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="You are already a member of this workspace"
        ) from None
    workspace = await session.get(service.Workspace, membership.workspace_id)
    if workspace is None:  # pragma: no cover - invite implies existence
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Workspace not found")
    count = len(await service.list_members(session, workspace.id))
    return WorkspaceOut(
        id=workspace.id,
        name=workspace.name,
        is_personal=False,  # viewer-relative: they were invited, not the creator
        created_at=workspace.created_at,
        role=membership.role,
        member_count=count,
        share_stats=membership.share_stats,
        is_shared=not workspace.is_personal,
    )


@router.patch(
    "/workspaces/{workspace_id}/membership/me",
    response_model=MemberOut,
    summary="Update own membership (share-stats toggle)",
)
async def update_my_membership(
    workspace_id: uuid.UUID,
    body: MembershipMeUpdate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> MemberOut:
    """While share_stats is on, your completions, times, stats, and speed
    data are visible to this workspace's other members. Private by default."""
    membership = await service.set_share_stats(session, workspace_id, user.id, body.share_stats)
    if membership is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Membership not found")
    return MemberOut(
        user_id=user.id,
        display_name=service.member_label(user),
        email=user.email,
        role=membership.role,
        share_stats=membership.share_stats,
    )


@router.delete(
    "/workspaces/{workspace_id}/membership/me",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Leave a shared workspace (members; owners cannot leave)",
)
async def leave_workspace(
    workspace_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    try:
        await service.leave_workspace(session, workspace_id, user.id)
    except LookupError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Membership not found") from None
    except service.OwnerCannotLeave as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, detail=str(exc)) from exc
    return None


@router.post(
    "/invites",
    response_model=InviteCreated,
    status_code=status.HTTP_201_CREATED,
    summary="Create a workspace invite (owner or superuser)",
)
async def create_invite(
    body: InviteCreate,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> InviteCreated:
    if not await _can_manage(session, body.workspace_id, user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Only the workspace owner can create invites",
        )
    if body.role != "member":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Invites can only grant the member role",
        )
    invite, raw = await service.create_invite(
        session, body.workspace_id, body.role, user.id, body.expires_in_days
    )
    return InviteCreated(
        id=invite.id,
        workspace_id=invite.workspace_id,
        role=invite.role,
        created_at=invite.created_at,
        expires_at=invite.expires_at,
        used_at=invite.used_at,
        token=raw,
    )


@router.get(
    "/invites",
    response_model=list[InviteOut],
    summary="List invites for a workspace (owner or superuser)",
)
async def list_invites(
    workspace_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> list[InviteOut]:
    if not await _can_manage(session, workspace_id, user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Only the workspace owner can list invites",
        )
    invites = await service.list_invites(session, workspace_id)
    return [InviteOut.model_validate(invite) for invite in invites]


@router.delete(
    "/invites/{invite_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Revoke (delete) an invite (owner or superuser)",
)
async def revoke_invite(
    invite_id: uuid.UUID,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> None:
    invite = await session.get(Invite, invite_id)
    if invite is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Invite not found")
    if not await _can_manage(session, invite.workspace_id, user):
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            detail="Only the workspace owner can revoke invites",
        )
    await service.revoke_invite(session, invite_id)
    return None


async def _can_manage(session: AsyncSession, workspace_id: uuid.UUID, user: User) -> bool:
    if user.is_superuser:
        return True
    role = await service.get_membership_role(session, workspace_id, user.id)
    return role == "owner"
