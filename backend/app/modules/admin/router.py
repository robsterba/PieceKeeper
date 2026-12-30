import uuid

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.admin import integrations, service
from app.modules.admin.schemas import (
    AdminOverviewOut,
    AdminPasswordResetIn,
    AdminShareOut,
    AdminUserDetail,
    AdminUserOut,
    AdminUserPage,
    AdminUserUpdate,
    IntegrationsProbe,
    IntegrationsProbeIn,
    IntegrationsStatus,
)
from app.modules.auth.deps import current_superuser, get_user_manager
from app.modules.auth.manager import UserManager
from app.modules.auth.models import User

router = APIRouter(tags=["admin"])


@router.get(
    "/admin/overview",
    response_model=AdminOverviewOut,
    summary="Instance-wide aggregates: catalog, accounts, activity, top puzzles (superuser)",
)
async def get_overview(
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> AdminOverviewOut:
    """The admin Overview card (v1.1): counts only — how the instance is
    doing, never who is doing what."""
    return await service.overview(session)


@router.get(
    "/admin/users",
    response_model=AdminUserPage,
    summary="List accounts one page at a time, optionally narrowed by email substring (superuser)",
)
async def list_users(
    q: str | None = Query(None, description="Email substring filter"),
    limit: int = Query(50, ge=1, le=100),
    offset: int = Query(0, ge=0),
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> AdminUserPage:
    return await service.list_users(session, q, limit=limit, offset=offset)


@router.get(
    "/admin/users/{user_id}",
    response_model=AdminUserDetail,
    summary="One account: memberships with roles and aggregate activity counts (superuser)",
)
async def get_user(
    user_id: uuid.UUID,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> AdminUserDetail:
    return await service.user_detail(session, user_id)


@router.patch(
    "/admin/users/{user_id}",
    response_model=AdminUserOut,
    summary="Promote/demote, deactivate/reactivate, or fix a display name (superuser)",
)
async def update_user(
    user_id: uuid.UUID,
    body: AdminUserUpdate,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> AdminUserOut:
    return await service.update_account(session, user.id, user_id, body)


@router.post(
    "/admin/users/{user_id}/reset-password",
    response_model=AdminUserOut,
    summary="Set a new password for an account and kill its sessions (superuser)",
)
async def reset_password(
    user_id: uuid.UUID,
    body: AdminPasswordResetIn,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
    user_manager: UserManager = Depends(get_user_manager),
) -> AdminUserOut:
    """Admin-set reset (v1.1): hashing goes through the same user manager
    as self-service changes, and every live session is revoked so the old
    password stops working immediately, not at the next token expiry."""
    target = await session.get(User, user_id)
    if target is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="USER_NOT_FOUND")
    from app.modules.auth import schemas as auth_schemas

    # The manager takes (update, user) and runs the same password
    # validation + hashing as a self-service change.
    await user_manager.update(auth_schemas.UserUpdate(password=body.password), target)
    from app.modules.auth import service as auth_service

    await auth_service.revoke_all_refresh_tokens(session, target.id)
    await session.refresh(target)
    return service._out(target)


@router.get(
    "/admin/shares",
    response_model=list[AdminShareOut],
    summary="Every share link with owner and workspace, live ones first (superuser)",
)
async def list_shares(
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> list[AdminShareOut]:
    return await service.list_shares(session)


@router.delete(
    "/admin/shares/{share_id}",
    response_model=AdminShareOut,
    summary="Revoke any share link — the public-surface kill switch (superuser)",
)
async def revoke_share(
    share_id: uuid.UUID,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> AdminShareOut:
    """Idempotent: an already-revoked link stays revoked."""
    return await service.revoke_share(session, share_id)


@router.get(
    "/admin/integrations",
    response_model=IntegrationsStatus,
    summary="Lookup integrations status (superuser)",
)
async def get_integrations(
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> IntegrationsStatus:
    """The passive snapshot behind the admin Integrations card: provider
    configuration, sidecar reachability, worker heartbeat and backlog, and
    the cached provider answers. Read-only, no quota spent."""
    return await integrations.integrations_status(session)


@router.post(
    "/admin/integrations/probe",
    response_model=IntegrationsProbe,
    summary="Live-check the configured lookup providers (superuser)",
)
async def probe_integrations(
    body: IntegrationsProbeIn,
    user: User = Depends(current_superuser),
) -> IntegrationsProbe:
    """Exercise each configured provider once. The serper check spends one
    search credit; the sidecar check is free. Writes nothing — probes call
    providers directly, not the caching enrichment path."""
    return await integrations.probe_integrations(body.barcode)
