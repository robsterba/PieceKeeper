"""MySpeedPuzzling endpoints (settings page): link status, token save and
removal, results preview, and the import itself."""

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import get_session
from app.modules.auth.deps import current_user
from app.modules.auth.models import User
from app.modules.msp import service
from app.modules.msp.client import MspTokenRejected, MspUnavailable
from app.modules.msp.schemas import (
    MspImportIn,
    MspImportReportOut,
    MspPreviewIn,
    MspPreviewOut,
    MspStatusOut,
    MspTokenIn,
)

router = APIRouter(prefix="/msp", tags=["MySpeedPuzzling"])


@router.get("", response_model=MspStatusOut, summary="Link status for the caller")
async def msp_status(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> MspStatusOut:
    return await service.link_status(session, user.id)


@router.put(
    "/token",
    response_model=MspStatusOut,
    summary="Save (and validate) a personal access token",
)
async def msp_save_token(
    payload: MspTokenIn,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> MspStatusOut:
    try:
        return await service.save_token(session, user.id, payload.token)
    except MspTokenRejected as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="MySpeedPuzzling rejected that token — check it and try again.",
        ) from exc
    except MspUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc


@router.delete("/token", status_code=204, summary="Unlink the account")
async def msp_delete_token(
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> Response:
    await service.delete_token(session, user.id)
    return Response(status_code=204)


@router.post(
    "/results/preview",
    response_model=MspPreviewOut,
    summary="The account's results, mapped to what an import would do",
)
async def msp_preview(
    payload: MspPreviewIn,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> MspPreviewOut:
    try:
        return await service.preview_results(session, user.id, payload.workspace_id)
    except service.NotLinked as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="Link a MySpeedPuzzling token first."
        ) from exc
    except service.WorkspaceNotAllowed as exc:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="Not a workspace you belong to."
        ) from exc
    except MspTokenRejected as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="MySpeedPuzzling rejected the stored token — relink it in settings.",
        ) from exc
    except MspUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc


@router.post(
    "/import",
    response_model=MspImportReportOut,
    summary="Import selected results as completions",
)
async def msp_import(
    payload: MspImportIn,
    user: User = Depends(current_user),
    session: AsyncSession = Depends(get_session),
) -> MspImportReportOut:
    try:
        return await service.import_results(session, user.id, payload)
    except service.NotLinked as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="Link a MySpeedPuzzling token first."
        ) from exc
    except service.WorkspaceNotAllowed as exc:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, detail="Not a workspace you belong to."
        ) from exc
    except service.ImportConflict as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="Some of those results were imported while this run was going — "
            "load the preview again and retry.",
        ) from exc
    except MspTokenRejected as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            detail="MySpeedPuzzling rejected the stored token — relink it in settings.",
        ) from exc
    except MspUnavailable as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
