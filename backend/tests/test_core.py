"""Core plumbing: version pipeline, engine caching, SPA serving, CORS wiring."""

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.app import SPAStaticFiles, _mount_spa, create_app
from app.core.config import get_settings
from app.core.db import get_engine
from app.core.version import get_version


def test_get_version_reads_repo_version_file():
    version = get_version()
    assert version == Path(__file__).resolve().parents[2].joinpath("VERSION").read_text().strip()
    assert version  # VERSION file is the source of truth and must not be empty


def test_get_version_falls_back_to_empty_when_missing(tmp_path):
    assert get_version(candidates=[tmp_path / "VERSION"]) == ""


def test_get_version_skips_blank_candidates(tmp_path):
    blank = tmp_path / "blank"
    blank.write_text("   \n", encoding="utf-8")
    good = tmp_path / "good"
    good.write_text("9.9.9", encoding="utf-8")
    assert get_version(candidates=[blank, good]) == "9.9.9"


def test_create_app_requires_jwt_secret(monkeypatch):
    # Hermetic: bypass get_settings entirely so dev .env files (env_file
    # lookup) cannot satisfy the secret.
    import app.core.app as app_module
    from app.core.config import Settings

    monkeypatch.setattr(app_module, "get_settings", lambda: Settings(jwt_secret=""))
    with pytest.raises(RuntimeError, match="JWT_SECRET"):
        create_app()


def test_main_module_exposes_app():
    import app.main

    assert app.main.app is not None


def test_get_engine_is_cached_per_url():
    assert get_engine() is get_engine()


def test_cors_middleware_added_when_origins_configured(monkeypatch):
    monkeypatch.setenv("CORS_ORIGINS", '["http://localhost:5173"]')
    get_settings.cache_clear()
    try:
        app = create_app()
        assert any(m.cls is CORSMiddleware for m in app.user_middleware)
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()


def test_no_cors_middleware_without_origins():
    app = create_app()
    assert not any(m.cls is CORSMiddleware for m in app.user_middleware)


def test_mount_spa_mounts_when_dist_exists(tmp_path):
    (tmp_path / "index.html").write_text("<html>pk</html>", encoding="utf-8")
    app = FastAPI()
    _mount_spa(app, candidates=[tmp_path])
    assert any(getattr(route, "name", "") == "spa" for route in app.routes)


def test_mount_spa_noop_without_dist(tmp_path):
    app = FastAPI()
    _mount_spa(app, candidates=[tmp_path])
    assert not any(getattr(route, "name", "") == "spa" for route in app.routes)


async def test_spa_static_files_falls_back_to_index(tmp_path):
    (tmp_path / "index.html").write_text("<html>pk-shell</html>", encoding="utf-8")
    files = SPAStaticFiles(directory=str(tmp_path), html=True)
    scope = {"type": "http", "method": "GET", "headers": []}

    response = await files.get_response("missing.html", scope)
    assert response.status_code == 200
    assert Path(response.path).name == "index.html"

    response = await files.get_response("index.html", scope)
    assert response.status_code == 200
    assert Path(response.path).name == "index.html"


# ---- v0.12.1: the app shell and the service worker revalidate on every load ----


def _spa(tmp_path, files: dict[str, str]) -> SPAStaticFiles:
    for name, content in files.items():
        target = tmp_path / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return SPAStaticFiles(directory=str(tmp_path), html=True)


def _scope(path: str) -> dict:
    return {"type": "http", "method": "GET", "headers": [], "path": f"/{path}"}


async def test_spa_shell_and_sw_revalidate_on_every_load(tmp_path):
    files = _spa(
        tmp_path,
        {
            "index.html": "<html>pk-shell</html>",
            "sw.js": "self.addEventListener('install', () => {});",
        },
    )

    # Every route that ends up serving the shell: the root, the file itself,
    # and the history-mode fallback for a deep link like /admin.
    for path in ("", "index.html", "admin"):
        response = await files.get_response(path, _scope(path))
        assert response.status_code == 200
        assert response.headers["Cache-Control"] == "no-cache"

    response = await files.get_response("sw.js", _scope("sw.js"))
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "no-cache"


async def test_hashed_assets_keep_default_caching(tmp_path):
    """Content-hashed assets change names with every build — they can stay
    indefinitely cacheable, which is the whole point of the hash."""
    files = _spa(
        tmp_path,
        {
            "index.html": "<html>pk-shell</html>",
            "assets/index-CaH4h3d.js": "console.log('pk')",
            "icons/icon-192.png": "png",
        },
    )

    for path in ("assets/index-CaH4h3d.js", "icons/icon-192.png"):
        response = await files.get_response(path, _scope(path))
        assert response.status_code == 200
        assert "Cache-Control" not in response.headers
