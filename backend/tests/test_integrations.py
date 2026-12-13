"""Admin integration diagnostics (v0.12): the passive status snapshot and
the live provider probe. Everything here is read-only — the probe in
particular must never touch the catalog or the barcode_lookups cache."""

import uuid

import httpx
from sqlalchemy import select

from app.modules.admin import integrations
from app.modules.admin.schemas import SidecarStatus
from app.modules.catalog import service
from app.modules.catalog.models import BarcodeLookup, Puzzle

from .conftest import bearer, invited_user
from .test_lookup import (
    SERPER_HIT,
    STORE_PAGE,
    FakeProvider,
    ProviderMatch,
    _serper_transport,
    _stub_fetch,
    _wire_serper,
    _wire_sidecar,
)

PASSWORD = "correct-horse-battery"

SIDECAR_STATUS = {
    "upstreams": [
        {"name": "upcitemdb", "configured": True},
        {"name": "eandb", "configured": True},
    ],
    "corpus": 2801,
    "misses": 12,
    "by_source": {"uhtt": 2800, "eandb": 1},
}


def _wire_providers(monkeypatch, names: list[str]) -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_providers", names, raising=False)


# ---- Passive snapshot: provider chain --------------------------------------


async def test_provider_statuses_empty_when_none_configured():
    assert await integrations.provider_statuses() == []


async def test_provider_statuses_report_misconfiguration(monkeypatch):
    _wire_providers(monkeypatch, ["serper", "nope", "http"])
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_serper_key", "", raising=False)
    monkeypatch.setattr(get_settings(), "lookup_http_url", "", raising=False)

    statuses = {row.name: row for row in await integrations.provider_statuses()}
    assert statuses["serper"].configured is False
    assert "LOOKUP_SERPER_KEY" in (statuses["serper"].error or "")
    assert statuses["nope"].configured is False
    assert "Unknown provider" in (statuses["nope"].error or "")
    assert statuses["http"].configured is False
    assert "LOOKUP_HTTP_URL" in (statuses["http"].error or "")


async def test_provider_statuses_ok_when_configured(monkeypatch):
    _wire_providers(monkeypatch, ["http", "serper"])
    _wire_sidecar(monkeypatch)
    _wire_serper(monkeypatch)

    statuses = {row.name: row for row in await integrations.provider_statuses()}
    assert statuses["http"].configured is True
    assert statuses["serper"].configured is True
    assert statuses["http"].error is None


# ---- Passive snapshot: sidecar ping -----------------------------------------


async def test_sidecar_status_when_not_wired_up():
    status = await integrations.sidecar_status()
    assert status.configured is False
    assert status.reachable is None
    assert "LOOKUP_HTTP_URL" in (status.error or "")


async def test_sidecar_status_reachable(monkeypatch):
    _wire_providers(monkeypatch, ["http"])
    _wire_sidecar(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/status"
        return httpx.Response(200, json=SIDECAR_STATUS)

    status = await integrations.sidecar_status(transport=httpx.MockTransport(handler))
    assert status.configured is True
    assert status.reachable is True
    assert status.corpus == 2801
    assert status.misses == 12
    assert status.by_source == {"uhtt": 2800, "eandb": 1}
    assert [(u.name, u.configured) for u in (status.upstreams or [])] == [
        ("upcitemdb", True),
        ("eandb", True),
    ]
    assert (status.latency_ms or 0) >= 0
    assert status.error is None


async def test_sidecar_status_unreachable_reports_the_error(monkeypatch):
    _wire_providers(monkeypatch, ["http"])
    _wire_sidecar(monkeypatch)

    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("cannot reach the sidecar")

    status = await integrations.sidecar_status(transport=httpx.MockTransport(handler))
    assert status.configured is True
    assert status.reachable is False
    assert "sidecar" in (status.error or "")
    # The error names the address it tried — the fix is usually in that URL.
    assert "pinged http://lookup:8000/api/status" in (status.error or "")


async def test_sidecar_error_names_a_host_port_mistake(monkeypatch):
    """The real-world case (a production v0.12.1 deploy): LOOKUP_HTTP_URL
    carried the host-published port. The card must say which URL refused,
    so the ten-second diagnosis is "8010 doesn't belong there"."""
    _wire_providers(monkeypatch, ["http"])
    _wire_sidecar(monkeypatch, url="http://lookup:8010/api/barcode")

    def handler(_request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("All connection attempts failed")

    status = await integrations.sidecar_status(transport=httpx.MockTransport(handler))
    assert status.reachable is False
    assert (status.error or "").endswith("— pinged http://lookup:8010/api/status")


async def test_sidecar_http_error_does_not_duplicate_the_url(monkeypatch):
    """httpx status errors already embed the URL; the card must not say it
    twice (a stale sidecar without /api/status answers 404)."""
    _wire_providers(monkeypatch, ["http"])
    _wire_sidecar(monkeypatch)

    status = await integrations.sidecar_status(
        transport=httpx.MockTransport(lambda r: httpx.Response(404))
    )
    assert status.reachable is False
    assert "404" in (status.error or "")
    assert (status.error or "").count("/api/status") == 1


# ---- Passive snapshot: worker queue and cached enrichment --------------------


async def test_worker_status_reports_backlog(app):
    from app.core.db import get_session_factory
    from app.core.tasks import defer

    barcode = f"410{uuid.uuid4().hex[:10]}"
    await defer(service.ENRICH_TASK, barcode=barcode)

    async with get_session_factory()() as session:
        status = await integrations.worker_status(session)
    # No worker process runs in tests: no heartbeat, but the queued job shows.
    assert status.alive is False
    assert status.last_heartbeat_age_seconds is None
    assert (status.todo or 0) >= 1
    assert status.oldest_todo_age_seconds is not None
    assert status.oldest_todo_age_seconds >= 0
    assert status.error is None


async def test_enrichment_status_counts_cached_answers(app):
    from app.core.db import get_session_factory

    found = f"420{uuid.uuid4().hex[:10]}"
    missed = f"430{uuid.uuid4().hex[:10]}"
    provider = FakeProvider({found: ProviderMatch(brand="B", title="T", piece_count=500)})
    async with get_session_factory()() as session:
        await service.enrich_barcode(session, found, [provider])
        await service.enrich_barcode(session, missed, [provider])
        status = await integrations.enrichment_status(session)
    assert status.cached_lookups >= 2
    assert status.found >= 1
    assert status.by_provider.get("fake") == 2
    assert status.last_completed_at is not None


# ---- Endpoints: auth and wiring ----------------------------------------------


async def test_integrations_requires_superuser(api, admin):
    invited = await invited_user(api, admin, "plain", PASSWORD)
    assert (await api.get("/api/v1/admin/integrations")).status_code == 401
    response = await api.get("/api/v1/admin/integrations", headers=bearer(invited["tokens"]))
    assert response.status_code == 403

    response = await api.get("/api/v1/admin/integrations", headers=bearer(admin["tokens"]))
    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"providers", "sidecar", "worker", "enrichment"}
    assert body["worker"]["alive"] is False  # no worker in the test stack


async def test_integrations_endpoint_wires_the_sidecar_ping(api, admin, monkeypatch):
    async def fake_sidecar_status(transport=None):
        return SidecarStatus(configured=True, reachable=True, corpus=42)

    monkeypatch.setattr(integrations, "sidecar_status", fake_sidecar_status)
    response = await api.get("/api/v1/admin/integrations", headers=bearer(admin["tokens"]))
    body = response.json()
    assert body["sidecar"] == {
        "configured": True,
        "reachable": True,
        "corpus": 42,
        "misses": None,
        "by_source": None,
        "upstreams": None,
        "latency_ms": None,
        "error": None,
    }


async def test_probe_endpoint_auth(api, admin):
    invited = await invited_user(api, admin, "prober", PASSWORD)
    barcode = {"barcode": "4005556244952"}
    assert (await api.post("/api/v1/admin/integrations/probe", json=barcode)).status_code == 401
    response = await api.post(
        "/api/v1/admin/integrations/probe", json=barcode, headers=bearer(invited["tokens"])
    )
    assert response.status_code == 403

    response = await api.post(
        "/api/v1/admin/integrations/probe", json=barcode, headers=bearer(admin["tokens"])
    )
    assert response.status_code == 200
    assert response.json() == {"barcode": "4005556244952", "results": []}


# ---- The live probe -----------------------------------------------------------


async def test_probe_exercises_each_configured_provider(monkeypatch):
    _wire_providers(monkeypatch, ["http", "serper"])
    _wire_sidecar(monkeypatch)
    _wire_serper(monkeypatch)
    _stub_fetch(monkeypatch, {"https://www.puzzlewarehouse.com/p/bookshop/": STORE_PAGE})

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == "lookup":
            return httpx.Response(200, json=SIDECAR_STATUS)
        assert request.url.host == "google.serper.dev"
        return httpx.Response(200, json=SERPER_HIT)

    probe = await integrations.probe_integrations(
        "4005556244952", transport=httpx.MockTransport(handler)
    )
    assert probe.barcode == "4005556244952"
    assert [row.status for row in probe.results] == ["ok", "ok"]
    assert "corpus holds 2801 rows" in (probe.results[0].detail or "")
    assert "Ravensburger" in (probe.results[1].detail or "")
    assert all(row.latency_ms >= 0 for row in probe.results)


async def test_probe_reports_no_match_and_skipped(monkeypatch):
    _wire_providers(monkeypatch, ["serper"])
    _wire_serper(monkeypatch)
    _stub_fetch(monkeypatch, {})

    probe = await integrations.probe_integrations(
        "4001234567890",
        transport=_serper_transport(lambda r: httpx.Response(200, json={"organic": []})),
    )
    assert probe.results[0].status == "no_match"
    assert "nobody lists this barcode" in (probe.results[0].detail or "")

    # A listed-but-misconfigured provider is skipped with its reason.
    _wire_providers(monkeypatch, ["serper", "http"])
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_serper_key", "", raising=False)
    monkeypatch.setattr(get_settings(), "lookup_http_url", "", raising=False)
    probe = await integrations.probe_integrations("4001234567890")
    assert [row.status for row in probe.results] == ["skipped", "skipped"]
    assert "LOOKUP_SERPER_KEY" in (probe.results[0].detail or "")
    assert "LOOKUP_HTTP_URL" in (probe.results[1].detail or "")


async def test_probe_reports_provider_errors(monkeypatch):
    _wire_providers(monkeypatch, ["serper"])
    _wire_serper(monkeypatch)

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"message": "Invalid API key"})

    probe = await integrations.probe_integrations(
        "4001234567890", transport=_serper_transport(handler)
    )
    assert probe.results[0].status == "error"
    assert "403" in (probe.results[0].detail or "")


async def test_probe_writes_nothing(app, monkeypatch):
    """The probe validates connectivity, not enrichment: no catalog row, no
    cache row — a repeated probe is free apart from the serper credit."""
    from app.core.db import get_session_factory

    _wire_providers(monkeypatch, ["serper"])
    _wire_serper(monkeypatch)
    _stub_fetch(monkeypatch, {"https://www.puzzlewarehouse.com/p/bookshop/": STORE_PAGE})
    barcode = f"440{uuid.uuid4().hex[:10]}"

    probe = await integrations.probe_integrations(
        barcode, transport=_serper_transport(lambda r: httpx.Response(200, json=SERPER_HIT))
    )
    assert probe.results[0].status == "ok"

    async with get_session_factory()() as session:
        assert await session.get(BarcodeLookup, barcode) is None
        puzzles = (
            await session.execute(select(Puzzle).where(Puzzle.barcode == barcode))
        ).scalar_one_or_none()
    assert puzzles is None
