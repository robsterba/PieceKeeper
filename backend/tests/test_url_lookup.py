"""Add-by-URL lookup (build brief: add-by-url): parser layers, the SSRF guard
matrix, fetch behavior through the transport seam, and endpoint composition
with the barcode pipeline. No test touches a real store: parser inputs are
inline fixture pages, fetches run through httpx MockTransport."""

import socket
import time
import uuid

import httpx
import pytest

from app.modules.catalog import service as catalog_service
from app.modules.catalog.models import Puzzle
from app.modules.url_ingest import service
from app.modules.url_ingest.schemas import UrlLookupOut

from .conftest import bearer, invited_user

PASSWORD = "correct-horse-battery"

# ---- Fixture pages: one per store class the research probes identified ------

# Manufacturer shop (ravensburger.us style): JSON-LD Product, pieces in the
# name, no EAN published.
MANUFACTURER_HTML = """
<html><head><title>Ravensburger The Bookshop 1000 Pieces | Official Shop</title>
<meta property="og:image" content="https://cdn.ravensburger.example/bookshop.jpg">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
"name":"The Bookshop 1000 Pieces Puzzle","brand":{"name":"Ravensburger"},
"description":"Artwork by Aimee Stewart. Finished size 70 x 50 cm.",
"image":"/images/products/bookshop-1000.jpg"}</script>
</head><body></body></html>
"""

# Specialty puzzle retailer (puzzlewarehouse.com style): JSON-LD with GTIN.
RETAILER_HTML = """
<html><head><title>The Bookshop 1000 Piece Jigsaw Puzzle | PuzzleWarehouse.com</title>
<meta property="og:title" content="The Bookshop 1000 Piece Jigsaw Puzzle">
<meta property="og:image" content="/images/bookshop_500x.jpg">
<meta property="og:site_name" content="Puzzle Warehouse">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product",
"name":"The Bookshop 1000 Piece Jigsaw Puzzle","brand":{"name":"Ravensburger"},
"gtin":"4005556123456","sku":"PW-12345",
"description":"Finished size 27 x 20 inches. 1000 pieces.",
"image":"https://cdn.puzzlewarehouse.example/img/bookshop.jpg"}</script>
</head><body></body></html>
"""

# OG-only shop (no JSON-LD): title, image, site_name as a weak brand hint.
OG_ONLY_HTML = """
<html><head>
<meta property="og:title" content="Cobble Hill Harbor Lights 750 Piece Puzzle">
<meta property="og:image" content="https://shop.example.com/img/harbor.jpg">
<meta property="og:site_name" content="Harbor Puzzle Co">
</head><body></body></html>
"""

# JS-rendered shell: nothing to read. Graceful empty hint, never an error.
SHELL_HTML = """<html><body><div id="root"></div><script>boot()</script></body></html>"""


@pytest.fixture
async def user(api, admin):
    return await invited_user(api, admin, "url", PASSWORD)


# ---- Parser: pure functions over the HTML string -----------------------------


def test_parses_manufacturer_page():
    hint = service.extract_hint(MANUFACTURER_HTML, "https://shop.example.com/p/12345/")
    assert hint.title == "The Bookshop"
    assert hint.brand == "Ravensburger"
    assert hint.piece_count == 1000
    assert hint.artist == "Aimee Stewart"
    assert hint.dimensions == "70 x 50 cm"
    # relative JSON-LD image absolutized against the page URL
    assert hint.image_url == "https://shop.example.com/images/products/bookshop-1000.jpg"
    assert hint.barcode is None


def test_parses_retailer_page_with_gtin():
    hint = service.extract_hint(RETAILER_HTML, "https://www.puzzlewarehouse.com/p/bookshop/")
    assert hint.title == "The Bookshop"
    assert hint.brand == "Ravensburger"
    assert hint.piece_count == 1000
    assert hint.barcode == "4005556123456"
    assert hint.image_url == "https://cdn.puzzlewarehouse.example/img/bookshop.jpg"


def test_parses_og_only_page_with_site_name_brand_hint():
    hint = service.extract_hint(OG_ONLY_HTML, "https://shop.example.com/harbor")
    assert hint.title == "Cobble Hill Harbor Lights"
    assert hint.brand == "Harbor Puzzle Co"  # weak hint; user confirms on the form
    assert hint.piece_count == 750
    assert hint.image_url == "https://shop.example.com/img/harbor.jpg"
    assert hint.barcode is None


def test_js_shell_page_yields_empty_hint():
    hint = service.extract_hint(SHELL_HTML, "https://shop.example.com/product")
    assert hint == service.ProductHint()


def test_title_cleanup_strips_brand_pieces_and_fillers():
    html = """<script type="application/ld+json">{"@type":"Product",
    "name":"Ravensburger - Blossom Bounty 1000pc Jigsaw Puzzle | Ravensburger Shop",
    "brand":"Ravensburger"}</script>"""
    hint = service.extract_hint(html, "https://x.example/p/1")
    assert hint.title == "Blossom Bounty"


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("A 1000 piece puzzle", 1000),
        ("1000-piece puzzle", 1000),
        ("1,000 pieces of fun", 1000),
        ("1.000 Teile", 1000),
        ("35 pcs travel size", 35),
        ("2 x 500 pieces double pack", None),  # multipack: per-box count trap
        ("only $19.99 for this 500 pieces set", 500),
        ("999999 pieces", None),  # absurd: regex caps at 5 digits with separator groups
        ("ages 6+ and up", None),
    ],
)
def test_piece_count_heuristics(text, expected):
    assert service._pick_piece_count(text) == expected


def test_artist_and_dimensions_extraction():
    assert service._extract_artist("Beautiful scene. Artwork by Aimee Stewart.") == "Aimee Stewart"
    assert service._extract_artist("Artist: Claude Monet, printed in full color") == "Claude Monet"
    assert service._extract_artist("no artist mentioned") is None
    assert service._extract_dimensions("Finished size 70 x 50 cm") == "70 x 50 cm"
    assert service._extract_dimensions("Measures 27 x 20 inches") == "27 x 20 in"
    assert service._extract_dimensions("no sizes here") is None


def test_image_url_longer_than_schema_cap_is_dropped():
    long_url = "https://cdn.example.com/" + "a" * 1100
    hint = service.extract_hint(
        f'<meta property="og:image" content="{long_url}">', "https://x.example/p"
    )
    assert hint.image_url is None


def test_gtin_normalization_shapes():
    assert service._normalize_gtin("4005556123456") == "4005556123456"
    assert service._normalize_gtin("400-555-612-3456") == "4005556123456"  # EAN-13
    assert service._normalize_gtin("0123456789012") == "0123456789012"  # UPC-A as GTIN
    assert service._normalize_gtin("123456") is None  # neither EAN nor UPC length
    assert service._normalize_gtin(None) is None


# ---- SSRF guard: shape, IP matrix, DNS resolution --------------------------


@pytest.mark.parametrize(
    "url",
    [
        "ftp://shop.example.com/puzzle",
        "javascript:alert(1)",
        "/products/bookshop",  # relative: no scheme
        "http://user:pass@shop.example.com/p",
        "http://shop.example.com:99999/p",  # invalid port
    ],
)
def test_guard_rejects_url_shapes(url):
    with pytest.raises(service.UnsafeUrlError):
        service._validated_target(url)


@pytest.mark.parametrize(
    "host",
    [
        "localhost",
        "127.0.0.1",
        "10.0.0.5",
        "192.168.1.1",
        "172.20.0.3",
        "169.254.169.254",  # cloud metadata
        "100.64.1.9",  # CGNAT (not covered by stdlib is_private)
        "::1",
        "fd00::1",  # IPv6 ULA
        "0.0.0.0",
    ],
)
async def test_guard_rejects_private_targets(host):
    with pytest.raises(service.UnsafeUrlError):
        await service._resolve_public_ip(host, 80)


async def test_guard_rejects_private_hostname_via_dns(monkeypatch):
    def fake_getaddrinfo(host, port, *args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.1.2.3", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    with pytest.raises(service.UnsafeUrlError, match="private"):
        await service._resolve_public_ip("internal.example.com", 80)


async def test_guard_pins_a_public_ip(monkeypatch):
    def fake_getaddrinfo(host, port, *args, **kwargs):
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)
    assert await service._resolve_public_ip("shop.example.com", 443) == "93.184.216.34"


async def test_guard_relaxed_mode_is_explicit(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "url_lookup_allow_private_targets", True, raising=False)
    # e2e/CI stacks only: dial as-is instead of pinning.
    assert await service._resolve_public_ip("api", 8000) == "api"


# ---- fetch_page through the transport seam (offline) ------------------------


def _mock(Handler):
    return httpx.MockTransport(Handler)


def _pin_dns(monkeypatch):
    """Skip real DNS in fetch tests: resolve everything to a public IP."""

    async def fake_resolve(host, port):
        return host

    monkeypatch.setattr(service, "_resolve_public_ip", fake_resolve)


async def test_fetch_ok_reads_html(monkeypatch):
    _pin_dns(monkeypatch)
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["host"] = request.headers.get("Host")
        seen["sni"] = request.extensions.get("sni_hostname")
        return httpx.Response(200, text=RETAILER_HTML, headers={"Content-Type": "text/html"})

    result = await service.fetch_page(
        "https://www.puzzlewarehouse.com/p/bookshop/", transport=_mock(handler)
    )
    assert result.status == "ok"
    assert "PuzzleWarehouse" in result.html
    # Pinned dial: the URL host is the (here: passthrough) resolved target,
    # while Host and SNI keep the real hostname.
    assert seen["host"] == "www.puzzlewarehouse.com"
    assert seen["sni"] == "www.puzzlewarehouse.com"


async def test_fetch_sends_browser_grade_headers(monkeypatch):
    """Store bot-walls fingerprint the whole header set (AWS WAF started
    challenging the old tool-style headers on Puzzle Warehouse): the page
    fetch must read like a browser navigation or real product pages come
    back as unexecutable JS challenges."""
    _pin_dns(monkeypatch)
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update({k: v for k, v in request.headers.items()})
        return httpx.Response(200, text=RETAILER_HTML, headers={"Content-Type": "text/html"})

    result = await service.fetch_page(
        "https://www.puzzlewarehouse.com/p/bookshop/", transport=_mock(handler)
    )
    assert result.status == "ok"
    assert seen["user-agent"].startswith("Mozilla/5.0")
    assert seen["accept"].startswith("text/html")
    assert seen["accept-language"] == "en-US,en;q=0.9"
    assert seen["sec-fetch-dest"] == "document"
    assert seen["sec-fetch-mode"] == "navigate"
    assert seen["upgrade-insecure-requests"] == "1"


async def test_fetch_follows_safe_redirects(monkeypatch):
    _pin_dns(monkeypatch)

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/old":
            return httpx.Response(302, headers={"Location": "/p/bookshop/"})
        return httpx.Response(200, text=MANUFACTURER_HTML, headers={"Content-Type": "text/html"})

    result = await service.fetch_page("https://shop.example.com/old", transport=_mock(handler))
    assert result.status == "ok"
    assert result.final_url == "https://shop.example.com/p/bookshop/"


async def test_fetch_redirect_to_private_target_is_unsafe():
    # No DNS pinning here: the guard itself is under test. Both hops use IP
    # literals, so getaddrinfo never leaves the machine.
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(302, headers={"Location": "http://169.254.169.254/latest"})

    with pytest.raises(service.UnsafeUrlError):
        await service.fetch_page("https://93.184.216.34/p", transport=_mock(handler))


async def test_fetch_maps_statuses_to_reasons(monkeypatch):
    _pin_dns(monkeypatch)
    bot_wall = _mock(lambda request: httpx.Response(403, text="robot check"))
    result = await service.fetch_page("https://shop.example.com/x", transport=bot_wall)
    assert result == service.FetchResult("blocked")

    dead_link = _mock(lambda request: httpx.Response(404, text="gone"))
    result = await service.fetch_page("https://shop.example.com/gone", transport=dead_link)
    assert result.status == "blocked"

    json_api = _mock(lambda request: httpx.Response(200, json={"nope": True}))
    result = await service.fetch_page("https://shop.example.com/api", transport=json_api)
    assert result.status == "not_html"


async def test_fetch_sniffs_html_without_content_type(monkeypatch):
    _pin_dns(monkeypatch)
    transport = _mock(lambda request: httpx.Response(200, content=SHELL_HTML.encode()))
    result = await service.fetch_page("https://shop.example.com/shell", transport=transport)
    assert result.status == "ok"  # content-type missing, body sniffed


async def test_fetch_deadline_expires_as_timeout(monkeypatch):
    _pin_dns(monkeypatch)
    monkeypatch.setattr(service, "TOTAL_BUDGET_SECONDS", 0.0)
    transport = _mock(lambda request: httpx.Response(200, text=SHELL_HTML))
    result = await service.fetch_page("https://shop.example.com/p", transport=transport)
    assert result.status == "timeout"


# ---- fetch_image through the transport seam (v0.10.2 image mirroring) -------


def _tiny_png() -> bytes:
    from io import BytesIO

    from PIL import Image

    buffer = BytesIO()
    Image.new("RGB", (4, 3), (120, 40, 200)).save(buffer, format="PNG")
    return buffer.getvalue()


async def test_fetch_image_reads_bytes_and_sends_image_accept(monkeypatch):
    _pin_dns(monkeypatch)
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["accept"] = request.headers.get("Accept")
        seen["sec_fetch_dest"] = request.headers.get("Sec-Fetch-Dest")
        return httpx.Response(200, content=_tiny_png(), headers={"Content-Type": "image/png"})

    data, content_type = await service.fetch_image(
        "https://cdn.example.com/box.png", transport=_mock(handler)
    )
    assert data == _tiny_png()
    assert content_type == "image/png"
    assert seen["accept"].startswith("image/")  # CDNs 403 text/html Accepts
    assert seen["sec_fetch_dest"] == "image"  # the fetch reads as an image load


async def test_fetch_image_rejects_non_image_answers(monkeypatch):
    _pin_dns(monkeypatch)
    wall = _mock(
        lambda request: httpx.Response(
            200, text="<html>robot check</html>", headers={"Content-Type": "text/html"}
        )
    )
    assert await service.fetch_image("https://cdn.example.com/x", transport=wall) is None

    gone = _mock(lambda request: httpx.Response(404, content=b"gone"))
    assert await service.fetch_image("https://cdn.example.com/x", transport=gone) is None

    json_api = _mock(lambda request: httpx.Response(200, json={"nope": True}))
    assert await service.fetch_image("https://cdn.example.com/x", transport=json_api) is None


async def test_fetch_image_accepts_bare_image_content_type(monkeypatch):
    """Some store CDNs answer with "Content-Type: image" — no subtype. The
    bytes are real images (PIL downstream is the authority); the old
    image/-prefix gate discarded them and every mirror for the CDN's
    puzzles failed with a 422 (seen live on Puzzle Warehouse's CDN)."""
    _pin_dns(monkeypatch)
    transport = _mock(
        lambda request: httpx.Response(
            200, content=_tiny_png(), headers={"Content-Type": "image"}
        )
    )
    data, content_type = await service.fetch_image(
        "https://cdn.example.com/box.webp", transport=transport
    )
    assert data == _tiny_png()
    assert content_type == "image"


async def test_fetch_image_retries_dead_https_over_plain_http(monkeypatch):
    _pin_dns(monkeypatch)
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        if request.url.scheme == "https":
            raise httpx.ConnectError("no TLS on this host")
        return httpx.Response(200, content=_tiny_png(), headers={"Content-Type": "image/png"})

    data, _ = await service.fetch_image("https://cdn.example.com/box.png", transport=_mock(handler))
    assert data == _tiny_png()
    # The stored scheme was upgraded to https (mixed-content rule) but the
    # CDN only speaks http: exactly one retry, then success.
    assert calls == ["https://cdn.example.com/box.png", "http://cdn.example.com/box.png"]


async def test_fetch_image_no_retry_when_target_answers(monkeypatch):
    _pin_dns(monkeypatch)
    calls = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        return httpx.Response(404, content=b"gone")

    assert (
        await service.fetch_image("https://cdn.example.com/gone.png", transport=_mock(handler))
        is None
    )
    assert calls == ["https://cdn.example.com/gone.png"]


async def test_fetch_image_caps_body_size(monkeypatch):
    _pin_dns(monkeypatch)
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "media_max_upload_bytes", 32, raising=False)
    big = _mock(
        lambda request: httpx.Response(
            200, content=b"x" * 64, headers={"Content-Type": "image/png"}
        )
    )
    assert await service.fetch_image("https://cdn.example.com/big.png", transport=big) is None


# ---- Endpoint: auth, 422s, prefill, composition with the barcode pipeline ----


def _post_lookup(client, tokens, url):
    return client.post("/api/v1/url/lookup", headers=bearer(tokens), json={"url": url})


async def _patched_fetch(monkeypatch, html):
    async def fake_fetch(raw_url, **kwargs):
        return service.FetchResult("ok", html=html, final_url=raw_url)

    monkeypatch.setattr(service, "fetch_page", fake_fetch)


def _digit_barcode(prefix: str = "400") -> str:
    """A GTIN-shaped test barcode: digits only (uuid hex letters would be
    stripped by gtin normalization)."""
    return prefix + str(uuid.uuid4().int)[:10]


async def test_lookup_requires_auth(api):
    response = await api.post("/api/v1/url/lookup", json={"url": "https://shop.example.com/p"})
    assert response.status_code == 401


async def test_lookup_rejects_private_url(api, user):
    response = await _post_lookup(api, user["tokens"], "http://localhost:8000/api/v1/secret")
    assert response.status_code == 422
    assert "refusing" in response.json()["detail"] or "private" in response.json()["detail"]


async def test_lookup_rejects_non_http_url(api, user):
    response = await _post_lookup(api, user["tokens"], "ftp://shop.example.com/p")
    assert response.status_code == 422


async def test_lookup_prefills_from_store_page(api, user, monkeypatch):
    service._cache.clear()
    await _patched_fetch(monkeypatch, RETAILER_HTML)
    response = await _post_lookup(
        api, user["tokens"], "https://www.puzzlewarehouse.com/p/bookshop/"
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "found"
    assert body["domain"] == "www.puzzlewarehouse.com"
    assert body["title"] == "The Bookshop"
    assert body["brand"] == "Ravensburger"
    assert body["piece_count"] == 1000
    assert body["barcode"] == "4005556123456"
    assert body["catalog_match"] is None  # nothing in the catalog with that EAN yet


async def test_lookup_miss_reports_reason(api, user, monkeypatch):
    service._cache.clear()

    async def fake_fetch(raw_url, **kwargs):
        return service.FetchResult("blocked")

    monkeypatch.setattr(service, "fetch_page", fake_fetch)
    response = await _post_lookup(api, user["tokens"], "https://www.amazon.com/dp/B0XXXX")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "not_found"
    assert body["reason"] == "blocked"
    assert body["title"] is None


async def test_lookup_composes_gtin_with_catalog_match(api, user, monkeypatch, app):
    service._cache.clear()
    barcode = _digit_barcode()
    html = RETAILER_HTML.replace("4005556123456", barcode)
    await _patched_fetch(monkeypatch, html)
    await _arrange_puzzle(
        app,
        barcode=barcode,
        brand="Ravensburger",
        title="Bookshop",
        piece_count=1000,
        artist="Catalog Artist",
    )

    response = await _post_lookup(
        api, user["tokens"], "https://www.puzzlewarehouse.com/p/bookshop/"
    )
    body = response.json()
    assert body["status"] == "found"
    assert body["catalog_match"]["barcode"] == barcode
    # Catalog data wins; store data only fills gaps.
    assert body["title"] == "Bookshop"
    assert body["artist"] == "Catalog Artist"
    assert body["dimensions"] == "27 x 20 in"  # catalog has none; store fills


async def test_lookup_miss_with_providers_defers_enrichment(api, user, monkeypatch):
    service._cache.clear()
    barcode = _digit_barcode("401")
    html = RETAILER_HTML.replace("4005556123456", barcode)
    await _patched_fetch(monkeypatch, html)

    from app.modules.catalog.providers import LookupProvider, ProviderMatch

    class FakeProvider(LookupProvider):
        name = "fake"

        async def lookup(self, barcode: str) -> ProviderMatch | None:
            return None

    monkeypatch.setattr(
        "app.modules.catalog.providers.configured_providers", lambda: [FakeProvider()]
    )
    deferred: list[dict] = []

    async def fake_defer(name, **kwargs):
        deferred.append({"name": name, **kwargs})

    monkeypatch.setattr("app.core.tasks.defer", fake_defer)

    response = await _post_lookup(api, user["tokens"], "https://shop.example.com/p/1")
    assert response.status_code == 200
    assert deferred == [{"name": catalog_service.ENRICH_TASK, "barcode": barcode}]


async def test_lookup_rate_limits_and_caches(api, user, monkeypatch):
    service._cache.clear()
    calls: list[str] = []

    async def fake_fetch(raw_url, **kwargs):
        calls.append(raw_url)
        return service.FetchResult("ok", html=MANUFACTURER_HTML, final_url=raw_url)

    monkeypatch.setattr(service, "fetch_page", fake_fetch)
    tokens = user["tokens"]
    base = "https://shop.example.com/p/"

    # The cache serves the second call: one fetch for the same URL.
    first = await _post_lookup(api, tokens, base + "cached")
    assert first.status_code == 200
    await _post_lookup(api, tokens, base + "cached")
    assert len(calls) == 1

    # Unique URLs each fetch; the per-user limit (10/min) stops the 11th.
    statuses = [(await _post_lookup(api, tokens, base + f"u{i}")).status_code for i in range(9)]
    assert statuses == [200] * 9
    limited = await _post_lookup(api, tokens, base + "one-too-many")
    assert limited.status_code == 429
    assert len(calls) == 10  # the 11th never fetched


async def test_lookup_cached_result_survives_cache_ttl_window(api, user, monkeypatch):
    service._cache.clear()
    await _patched_fetch(monkeypatch, MANUFACTURER_HTML)
    first = (await _post_lookup(api, user["tokens"], "https://shop.example.com/p/x")).json()
    # Expire the cache entry: the next call refetches.
    entry = service._cache["https://shop.example.com/p/x"]
    service._cache["https://shop.example.com/p/x"] = service._CacheEntry(
        entry.fetched_at - (service.CACHE_TTL_SECONDS + 1), entry.fetch, entry.hint
    )
    second = (await _post_lookup(api, user["tokens"], "https://shop.example.com/p/x")).json()
    assert first == second
    assert service._cache_get("https://shop.example.com/p/x") is not None


async def test_rate_limit_window_slides(service_unused=None):
    service._rate_events.clear()
    user_id = uuid.uuid4()
    assert all(service.check_rate_limit(user_id) for _ in range(service.RATE_LIMIT_CALLS))
    assert not service.check_rate_limit(user_id)
    # The oldest event ages out of the window and budget frees up again.
    events = service._rate_events[user_id]
    events[0] = time.monotonic() - (service.RATE_LIMIT_WINDOW_SECONDS + 1)
    assert service.check_rate_limit(user_id)


async def _arrange_puzzle(app, **fields) -> None:
    from app.core.db import get_session_factory

    async with get_session_factory()() as session:
        session.add(Puzzle(source="user", **fields))
        await session.commit()


async def test_lookup_output_schema_roundtrip():
    out = UrlLookupOut(url="https://x.example/p", domain="x.example", status="found")
    assert out.model_dump(exclude_none=True) == {
        "url": "https://x.example/p",
        "domain": "x.example",
        "status": "found",
    }
