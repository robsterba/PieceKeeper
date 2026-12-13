import uuid

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.admin import integrations, service
from app.modules.admin.schemas import (
    AdminUserOut,
    AdminUserUpdate,
    IntegrationsProbe,
    IntegrationsProbeIn,
    IntegrationsStatus,
)
from app.modules.auth.deps import current_superuser
from app.modules.auth.models import User

router = APIRouter(tags=["admin"])


@router.get(
    "/admin/users",
    response_model=list[AdminUserOut],
    summary="List every account (superuser)",
)
async def list_users(
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> list[AdminUserOut]:
    return await service.list_users(session)


@router.patch(
    "/admin/users/{user_id}",
    response_model=AdminUserOut,
    summary="Promote or demote an account (superuser)",
)
async def update_user(
    user_id: uuid.UUID,
    body: AdminUserUpdate,
    user: User = Depends(current_superuser),
    session: AsyncSession = Depends(get_session),
) -> AdminUserOut:
    return await service.set_superuser(session, user.id, user_id, body.is_superuser)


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
