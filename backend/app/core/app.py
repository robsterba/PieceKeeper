import os
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import Response
from starlette.staticfiles import StaticFiles
from starlette.types import Scope

from app.core.config import get_settings
from app.core.db import get_session_factory
from app.core.version import get_version
from app.modules.auth.schemas import UserCreate, UserRead, UserUpdate


class SPAStaticFiles(StaticFiles):
    """Static file serving with history-mode SPA fallback to index.html.

    v0.12.1: the app shell and the service worker script revalidate on
    every load (Cache-Control: no-cache). A stale copy of either keeps the
    entire previous UI alive after a deploy — the browser cache and the
    Cloudflare edge both honor the header, so a deploy becomes visible on
    the next reload instead of "sometime later". Content-hashed assets keep
    default (indefinite) caching: their names change with every build.
    """

    REVALIDATE_ON_EVERY_LOAD = {"index.html", "sw.js"}

    def file_response(
        self,
        full_path: str | os.PathLike,
        stat_result: os.stat_result,
        scope: Scope,
        status_code: int = 200,
    ) -> Response:
        response = super().file_response(full_path, stat_result, scope, status_code)
        if Path(full_path).name in self.REVALIDATE_ON_EVERY_LOAD:
            # Applies to 200s and 304 revalidations alike (both are Responses
            # with mutable headers), so the rule survives conditional requests.
            response.headers["Cache-Control"] = "no-cache"
        return response

    async def get_response(self, path: str, scope):
        try:
            response = await super().get_response(path, scope)
        except StarletteHTTPException:
            response = None
        if getattr(response, "status_code", 404) == 404:
            return await super().get_response("index.html", scope)
        return response


def create_app() -> FastAPI:
    settings = get_settings()
    if not settings.jwt_secret:
        raise RuntimeError("JWT_SECRET must be set (compose .env or environment)")
    app = FastAPI(
        title="PieceKeeper API",
        version=get_version() or "0.0.0",
        docs_url="/api/docs",
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )

    if settings.cors_origins:
        app.add_middleware(
            CORSMiddleware,
            allow_origins=settings.cors_origins,
            allow_credentials=True,
            allow_methods=["*"],
            allow_headers=["*"],
        )

    @app.get("/health", summary="Liveness and database readiness")
    async def health() -> JSONResponse:
        try:
            async with get_session_factory()() as session:
                await session.execute(text("SELECT 1"))
        except Exception:
            return JSONResponse({"status": "unhealthy"}, status_code=503)
        return JSONResponse({"status": "ok"})

    @app.get(
        "/api/version",
        summary="App version (spec: VERSION file is the source of truth)",
    )
    async def version() -> dict[str, str]:
        return {"version": get_version()}

    # Routers are assembled here to keep module __init__ files import-free
    # (avoids auth.deps -> auth.manager -> workspace.service import cycles).
    from app.modules.admin.router import router as admin_router
    from app.modules.auth.deps import fastapi_users
    from app.modules.auth.router import router as auth_router
    from app.modules.catalog.router import media_router as catalog_media_router
    from app.modules.catalog.router import router as catalog_router
    from app.modules.collection.router import router as collection_router
    from app.modules.completions.router import router as completions_router
    from app.modules.feedback.router import router as feedback_router
    from app.modules.msp.router import router as msp_router
    from app.modules.recommendations.router import router as recommendations_router
    from app.modules.sharing.router import router as sharing_router
    from app.modules.stats.router import router as stats_router
    from app.modules.timers.router import router as timers_router
    from app.modules.url_ingest.router import router as url_ingest_router
    from app.modules.workspace.router import router as workspace_router

    app.include_router(auth_router, prefix="/api/v1/auth")
    app.include_router(
        fastapi_users.get_register_router(UserRead, UserCreate),
        prefix="/api/v1/auth",
    )
    app.include_router(
        fastapi_users.get_users_router(UserRead, UserUpdate),
        prefix="/api/v1/users",
    )
    app.include_router(workspace_router, prefix="/api/v1")
    app.include_router(catalog_router, prefix="/api/v1")
    app.include_router(catalog_media_router, prefix="/api/v1")
    app.include_router(collection_router, prefix="/api/v1")
    app.include_router(completions_router, prefix="/api/v1")
    app.include_router(stats_router, prefix="/api/v1")
    app.include_router(timers_router, prefix="/api/v1")
    app.include_router(sharing_router, prefix="/api/v1")
    app.include_router(recommendations_router, prefix="/api/v1")
    app.include_router(url_ingest_router, prefix="/api/v1")
    app.include_router(msp_router, prefix="/api/v1")
    app.include_router(feedback_router, prefix="/api/v1")
    app.include_router(admin_router, prefix="/api/v1")

    if settings.msp_fixture_enabled:
        from app.modules.msp.fixture import router as msp_fixture_router

        app.include_router(msp_fixture_router)

    _mount_spa(app)
    return app


def _mount_spa(app: FastAPI, candidates: list[Path] | None = None) -> None:
    """Serve the built frontend when it exists (production image / local build)."""
    if candidates is None:
        repo_root = Path(__file__).resolve().parents[3]
        candidates = [
            repo_root / "frontend" / "dist",
            Path("/app/static"),
        ]
    dist = next((p for p in candidates if (p / "index.html").is_file()), None)
    if dist is not None:
        app.mount("/", SPAStaticFiles(directory=str(dist), html=True), name="spa")
