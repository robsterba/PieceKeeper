"""Barcode lookup pipeline (build plan §6): endpoint resolution, provider
enrichment with the barcode_lookups cache, and the pluggable provider interface
exercised through fake providers (no real external API exists yet, §14).
"""

import uuid

import httpx
import pytest
from sqlalchemy import select

from app.modules.catalog import service
from app.modules.catalog.models import BarcodeLookup, Puzzle
from app.modules.catalog.providers import HttpLookupProvider, LookupProvider, ProviderMatch

from .conftest import bearer, invited_user

PASSWORD = "correct-horse-battery"


class FakeProvider(LookupProvider):
    """Test double: canned results per barcode, optionally flaky."""

    name = "fake"

    def __init__(
        self,
        results: dict[str, ProviderMatch | None] | None = None,
        fail_on: set[str] | None = None,
    ):
        self.results = results or {}
        self.fail_on = fail_on or set()
        self.calls: list[str] = []

    async def lookup(self, barcode: str) -> ProviderMatch | None:
        self.calls.append(barcode)
        if barcode in self.fail_on:
            raise RuntimeError("provider API down")
        return self.results.get(barcode)


@pytest.fixture
async def scanner(api, admin):
    return await invited_user(api, admin, "scan", PASSWORD)


def _lookup(client, tokens, barcode):
    return client.get(f"/api/v1/catalog/lookup?barcode={barcode}", headers=bearer(tokens))


async def _arrange_puzzle(app, **fields) -> None:
    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        session.add(Puzzle(source="user", **fields))
        await session.commit()


# ---- Endpoint: synchronous local resolution -------------------------------


async def test_lookup_miss_without_providers(api, scanner):
    response = await _lookup(api, scanner["tokens"], f"400{uuid.uuid4().hex[:10]}")
    assert response.status_code == 200
    body = response.json()
    assert body == {"status": "not_found", "puzzle": None, "source": None, "confidence": 0.0}


async def test_lookup_verified_catalog_entry(api, scanner, app):
    barcode = f"401{uuid.uuid4().hex[:10]}"
    await _arrange_puzzle(
        app, barcode=barcode, brand="B", title="T", piece_count=500, verified=True
    )
    body = (await _lookup(api, scanner["tokens"], f" {barcode} ")).json()  # normalized
    assert body["status"] == "found"
    assert body["source"] == "catalog"
    assert body["confidence"] == 1.0
    assert body["puzzle"]["barcode"] == barcode


async def test_lookup_unverified_community_entry(api, scanner, app):
    barcode = f"402{uuid.uuid4().hex[:10]}"
    await _arrange_puzzle(app, barcode=barcode, brand="B", title="T", piece_count=500)
    body = (await _lookup(api, scanner["tokens"], barcode)).json()
    assert body["status"] == "found"
    assert body["source"] == "community"
    assert body["confidence"] == 0.6


async def test_lookup_requires_auth(api, scanner):
    response = await api.get("/api/v1/catalog/lookup?barcode=400123")
    assert response.status_code == 401


# ---- Miss with providers configured: defer to the worker -------------------


async def test_lookup_miss_defers_enrichment(api, scanner, monkeypatch):
    barcode = f"403{uuid.uuid4().hex[:10]}"
    monkeypatch.setattr(
        "app.modules.catalog.providers.configured_providers", lambda: [FakeProvider()]
    )
    deferred: list[dict] = []

    async def fake_defer(name, **kwargs):
        deferred.append({"name": name, **kwargs})

    monkeypatch.setattr("app.core.tasks.defer", fake_defer)
    await _lookup(api, scanner["tokens"], barcode)
    assert deferred == [{"name": service.ENRICH_TASK, "barcode": barcode}]


async def test_lookup_miss_without_providers_never_defers(api, scanner, monkeypatch):
    deferred: list[dict] = []

    async def fake_defer(name, **kwargs):
        deferred.append(kwargs)

    monkeypatch.setattr("app.core.tasks.defer", fake_defer)
    await _lookup(api, scanner["tokens"], f"499{uuid.uuid4().hex[:10]}")
    assert deferred == []


# ---- Worker enrichment: providers, catalog growth, negative cache ----------


async def _enrich(app, barcode, providers):
    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        await service.enrich_barcode(session, barcode, providers)


async def test_enrich_creates_provider_sourced_catalog_entry(api, scanner, app):
    barcode = f"404{uuid.uuid4().hex[:10]}"
    provider = FakeProvider(
        {barcode: ProviderMatch(brand="Cobble Hill", title="Harbor", piece_count=750)}
    )
    await _enrich(app, barcode, [provider])

    body = (await _lookup(api, scanner["tokens"], barcode)).json()
    assert body["status"] == "found"
    assert body["source"] == "provider"
    assert body["puzzle"]["brand"] == "Cobble Hill"


async def test_enrich_is_cached_no_repeat_provider_calls(app):
    barcode = f"405{uuid.uuid4().hex[:10]}"
    provider = FakeProvider({barcode: ProviderMatch(brand="B", title="T", piece_count=100)})
    await _enrich(app, barcode, [provider])
    await _enrich(app, barcode, [provider])  # cache row short-circuits
    assert provider.calls == [barcode]

    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        row = await session.get(BarcodeLookup, barcode)
        assert row is not None and row.found is True
        puzzle = (
            await session.execute(select(Puzzle).where(Puzzle.barcode == barcode))
        ).scalar_one()
        assert puzzle.source == "provider"
        assert puzzle.verified is False


async def test_enrich_priority_order_and_flaky_providers(app):
    barcode = f"406{uuid.uuid4().hex[:10]}"
    flaky = FakeProvider(fail_on={barcode})  # configured first, but down
    backup = FakeProvider({barcode: ProviderMatch(brand="B2", title="T2", piece_count=100)})
    await _enrich(app, barcode, [flaky, backup])

    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        row = await session.get(BarcodeLookup, barcode)
        assert row.found is True and row.provider == backup.name


async def test_enrich_negative_cache_blocks_repeat_calls(app):
    barcode = f"407{uuid.uuid4().hex[:10]}"
    provider = FakeProvider()  # miss
    await _enrich(app, barcode, [provider])

    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        row = await session.get(BarcodeLookup, barcode)
        assert row.found is False

    await _enrich(app, barcode, [provider])
    assert provider.calls == [barcode]


async def test_unknown_provider_name_fails_fast(monkeypatch):
    from app.core.config import get_settings
    from app.modules.catalog.providers import configured_providers

    monkeypatch.setattr(get_settings(), "lookup_providers", ["nope"], raising=False)
    with pytest.raises(RuntimeError, match="nope"):
        configured_providers()


async def test_worker_registers_phase2_tasks():
    import app.worker  # noqa: F401  (register_tasks runs on import)
    from app.core.tasks import procrastinate_app

    assert service.ENRICH_TASK in procrastinate_app.tasks
    assert "completions.process_photo" in procrastinate_app.tasks


async def test_defer_enqueues_a_real_job(migrated_db):
    """The API-side defer writes a real queue row (connector opens lazily);
    the worker executes by name. This is the contract between the two."""
    from sqlalchemy import text

    from app.core.db import get_engine
    from app.core.tasks import defer

    barcode = f"408{uuid.uuid4().hex[:10]}"
    await defer(service.ENRICH_TASK, barcode=barcode)
    await defer("completions.process_photo", photo_id=None)  # None args dropped

    async with get_engine().connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT args FROM procrastinate_jobs WHERE task_name = :name"),
                {"name": service.ENRICH_TASK},
            )
        ).all()
    assert any(row[0]["barcode"] == barcode for row in rows)


# ---- The "http" provider: lookup sidecar adapter (v0.10) --------------------

SIDECAR_HIT = {
    "brand": "Ravensburger",
    "title": "Ravensburger Puzzle 1000 pcs. Sunset Over The Harbor",
    "piece_count": 1000,
    "artist": None,
    "dimensions": None,
    "image_url": None,
    "confidence": 0.7,
    "source": "uhtt",
}


def _sidecar_transport(handler):  # type: ignore[no-untyped-def]
    return httpx.MockTransport(handler)


def _wire_sidecar(monkeypatch, url="http://lookup:8000/api/barcode"):  # type: ignore[no-untyped-def]
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_http_url", url, raising=False)
    monkeypatch.setattr(get_settings(), "lookup_http_timeout_seconds", 2.0, raising=False)


async def test_http_provider_maps_a_sidecar_hit(monkeypatch):
    _wire_sidecar(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.path == "/api/barcode/4009991234567"
        return httpx.Response(200, json=SIDECAR_HIT)

    provider = HttpLookupProvider(transport=_sidecar_transport(handler))
    match = await provider.lookup("4009991234567")
    assert match == ProviderMatch(
        brand="Ravensburger",
        title="Ravensburger Puzzle 1000 pcs. Sunset Over The Harbor",
        piece_count=1000,
        artist=None,
        dimensions=None,
        image_url=None,
        confidence=0.7,
    )


async def test_http_provider_returns_none_on_sidecar_miss(monkeypatch):
    _wire_sidecar(monkeypatch)
    provider = HttpLookupProvider(transport=_sidecar_transport(lambda r: httpx.Response(404)))
    assert await provider.lookup("4991234567890") is None


async def test_http_provider_raises_on_sidecar_error(monkeypatch):
    """5xx is a retryable condition: raise, so the worker retries later."""
    _wire_sidecar(monkeypatch)
    provider = HttpLookupProvider(transport=_sidecar_transport(lambda r: httpx.Response(503)))
    with pytest.raises(httpx.HTTPStatusError):
        await provider.lookup("4991234567890")


async def test_http_provider_without_url_fails_fast(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_http_url", "", raising=False)
    with pytest.raises(RuntimeError, match="LOOKUP_HTTP_URL"):
        HttpLookupProvider()


async def test_http_provider_end_to_end_creates_a_hint(app, monkeypatch):
    """The real adapter feeds the real enrichment path: a sidecar hit
    becomes an unverified catalog entry the next scan resolves locally."""
    from app.core.db import get_session_factory

    barcode = "4009997654321"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "brand": "Schmidt Spiele",
                "title": "Schmidt Spiele Puzzle 500 Teile Karussell im Park",
                "piece_count": 500,
                "artist": None,
                "dimensions": None,
                "image_url": "http://img.example.com/karussell.jpg",
                "confidence": 0.7,
                "source": "uhtt",
            },
        )

    _wire_sidecar(monkeypatch)
    provider = HttpLookupProvider(transport=_sidecar_transport(handler))
    async with get_session_factory()() as session:
        await service.enrich_barcode(session, barcode, [provider])

    async with get_session_factory()() as session:
        puzzle = (
            await session.execute(select(Puzzle).where(Puzzle.barcode == barcode))
        ).scalar_one()
        assert puzzle.source == "provider"
        assert puzzle.brand == "Schmidt Spiele"
        assert puzzle.piece_count == 500
        assert puzzle.verified is False
        # The SPA is served over HTTPS: plain-http image URLs would be mixed
        # content, so stored URLs are scheme-upgraded.
        assert puzzle.image_url == "https://img.example.com/karussell.jpg"
    row = None
    async with get_session_factory()() as session:
        row = await session.get(BarcodeLookup, barcode)
    assert row is not None and row.found is True and row.provider == "http"


# ---- The "serper" provider: search, then parse with the URL-ingest pipeline ----

SERPER_BARCODE = "4001234567890"

STORE_PAGE = """
<html><head><title>The Bookshop 1000 Pieces - Puzzle Shop</title>
<meta property="og:title" content="The Bookshop 1000 Piece Jigsaw Puzzle">
<meta property="og:image" content="https://cdn.example.com/bookshop.jpg">
<script type="application/ld+json">{"@context":"https://schema.org",
"@type":"Product","name":"The Bookshop 1000 Piece Jigsaw Puzzle",
"brand":{"name":"Ravensburger"}}</script>
</head><body></body></html>
"""

SERPER_HIT = {
    "organic": [
        {
            "title": "The Bookshop 1000 Piece Jigsaw Puzzle",
            "link": "https://www.puzzlewarehouse.com/p/bookshop/",
        },
        {"title": "Some blog post", "link": "https://blog.example.com/puzzle-review"},
        {
            "title": "The Bookshop - Puzzlemika",
            "link": "https://trainer.puzzlemika.com/en/puzzle-base-ean/ravensburger/4001234567890",
        },
    ]
}


def _wire_serper(monkeypatch, key: str = "serper-key") -> None:
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_serper_key", key, raising=False)


def _serper_transport(handler) -> httpx.MockTransport:
    return httpx.MockTransport(handler)


def _stub_fetch(monkeypatch, pages: dict[str, str]):
    """Fake fetch_page keyed by URL: the value is the HTML ("" = miss)."""
    from app.modules.url_ingest import service as url_ingest_service
    from app.modules.url_ingest.service import FetchResult

    async def fake_fetch(raw_url: str, **_kwargs: object) -> FetchResult:
        html = pages.get(raw_url)
        if html is None:
            return FetchResult("blocked")
        return FetchResult("ok", html=html, final_url=raw_url)

    monkeypatch.setattr(url_ingest_service, "fetch_page", fake_fetch)


async def test_serper_provider_searches_then_parses(monkeypatch):
    _wire_serper(monkeypatch)
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = str(request.url)
        seen["key"] = request.headers.get("x-api-key", "")
        seen["body"] = request.read().decode()
        return httpx.Response(200, json=SERPER_HIT)

    _stub_fetch(
        monkeypatch,
        {"https://www.puzzlewarehouse.com/p/bookshop/": STORE_PAGE},
    )
    from app.modules.catalog.providers import SerperLookupProvider

    match = await SerperLookupProvider(transport=_serper_transport(handler)).lookup(SERPER_BARCODE)

    assert seen["path"] == "https://google.serper.dev/search"
    assert seen["key"] == "serper-key"
    import json

    assert json.loads(seen["body"]) == {"q": f'"{SERPER_BARCODE}" puzzle', "num": 10}
    assert match is not None
    assert match.brand == "Ravensburger"
    assert "Bookshop" in match.title
    assert match.piece_count == 1000
    assert match.image_url == "https://cdn.example.com/bookshop.jpg"
    assert match.confidence == 0.6


async def test_serper_provider_skips_candidates_until_one_parses(monkeypatch):
    _wire_serper(monkeypatch)
    asked: list[str] = []

    async def fake_fetch(raw_url: str, **_kwargs: object):
        from app.modules.url_ingest.service import FetchResult

        asked.append(raw_url)
        # The first candidate is a bot wall, the second a junk page.
        if raw_url.endswith("/bookshop/"):
            return FetchResult("blocked")
        if raw_url.startswith("https://blog."):
            return FetchResult("ok", html="<html><body>just words</body></html>", final_url=raw_url)
        return FetchResult("ok", html=STORE_PAGE, final_url=raw_url)

    from app.modules.url_ingest import service as url_ingest_service

    monkeypatch.setattr(url_ingest_service, "fetch_page", fake_fetch)
    from app.modules.catalog.providers import SerperLookupProvider

    match = await SerperLookupProvider(
        transport=_serper_transport(lambda r: httpx.Response(200, json=SERPER_HIT))
    ).lookup(SERPER_BARCODE)

    assert match is not None
    assert match.brand == "Ravensburger"
    assert asked[-1].endswith(SERPER_BARCODE)  # the third candidate answered


async def test_serper_provider_returns_none_when_nothing_parses(monkeypatch):
    _wire_serper(monkeypatch)
    _stub_fetch(monkeypatch, {})  # every fetch misses
    from app.modules.catalog.providers import SerperLookupProvider

    match = await SerperLookupProvider(
        transport=_serper_transport(lambda r: httpx.Response(200, json={"organic": []}))
    ).lookup(SERPER_BARCODE)
    assert match is None

    match = await SerperLookupProvider(
        transport=_serper_transport(lambda r: httpx.Response(200, json=SERPER_HIT))
    ).lookup(SERPER_BARCODE)
    assert match is None


async def test_serper_provider_rejects_hintless_products(monkeypatch):
    """A parsed page without a piece count is not a puzzle answer."""
    _wire_serper(monkeypatch)
    page = '<html><head><script type="application/ld+json">'
    page += '{"@type":"Product","name":"Cute Mug","brand":{"name":"Mug Co"}}</script>'
    page += "</head><body></body></html>"
    _stub_fetch(monkeypatch, {"https://shop.example.com/mug": page})
    from app.modules.catalog.providers import SerperLookupProvider

    body = {"organic": [{"title": "Cute Mug", "link": "https://shop.example.com/mug"}]}
    match = await SerperLookupProvider(
        transport=_serper_transport(lambda r: httpx.Response(200, json=body))
    ).lookup(SERPER_BARCODE)
    assert match is None


async def test_serper_provider_raises_on_transport_trouble(monkeypatch):
    """5xx from serper is a retryable condition: raise, miss for this scan."""
    _wire_serper(monkeypatch)
    from app.modules.catalog.providers import SerperLookupProvider

    provider = SerperLookupProvider(transport=_serper_transport(lambda r: httpx.Response(503)))
    with pytest.raises(httpx.HTTPStatusError):
        await provider.lookup(SERPER_BARCODE)


async def test_serper_provider_without_key_fails_fast(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "lookup_serper_key", "", raising=False)
    from app.modules.catalog.providers import SerperLookupProvider

    with pytest.raises(RuntimeError, match="LOOKUP_SERPER_KEY"):
        SerperLookupProvider()


async def test_serper_provider_end_to_end_creates_a_hint(app, monkeypatch):
    """The real adapter feeds the real enrichment path: a parsed store page
    becomes an unverified catalog entry the next scan resolves locally."""
    from app.core.db import get_session_factory
    from app.modules.catalog.providers import SerperLookupProvider

    _wire_serper(monkeypatch)
    _stub_fetch(
        monkeypatch,
        {"https://www.puzzlewarehouse.com/p/bookshop/": STORE_PAGE},
    )
    provider = SerperLookupProvider(
        transport=_serper_transport(lambda r: httpx.Response(200, json=SERPER_HIT))
    )
    async with get_session_factory()() as session:
        await service.enrich_barcode(session, SERPER_BARCODE, [provider])

    async with get_session_factory()() as session:
        puzzle = (
            await session.execute(select(Puzzle).where(Puzzle.barcode == SERPER_BARCODE))
        ).scalar_one()
        assert puzzle.source == "provider"
        assert puzzle.brand == "Ravensburger"
        assert "Bookshop" in puzzle.title
        assert puzzle.piece_count == 1000
        assert puzzle.verified is False
    async with get_session_factory()() as session:
        row = await session.get(BarcodeLookup, SERPER_BARCODE)
    assert row is not None and row.found is True and row.provider == "serper"
