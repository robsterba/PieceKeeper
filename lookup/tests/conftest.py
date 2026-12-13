"""Shared fixtures: an isolated SQLite file per test (tmp_path), app client."""

import pytest
from httpx import ASGITransport, AsyncClient

from app.config import get_settings


@pytest.fixture(autouse=True)
def fresh_settings(tmp_path, monkeypatch):
    """Point the sidecar at a throwaway DB and disable upstreams by default."""
    monkeypatch.setenv("LOOKUP_DB_PATH", str(tmp_path / "lookup.db"))
    monkeypatch.setenv("LOOKUP_UPCITEMDB_KEY", "")
    monkeypatch.setenv("LOOKUP_BOOTSTRAP_IMPORT", "")
    get_settings.cache_clear()
    from app import db, providers

    providers._image_bases.clear()
    db._engine = None
    db._sessions = None
    yield
    get_settings.cache_clear()
    providers._image_bases.clear()
    db._engine = None
    db._sessions = None


@pytest.fixture
async def db():
    from app.db import init_db

    await init_db()


@pytest.fixture
async def client():
    from app.db import init_db
    from app.main import app

    await init_db()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
