"""The MySpeedPuzzling adapter against a mocked transport: token header, the
/api/v1/puzzles?ean= card mapping, the public-image host derivation, the
barcode shape guard, and the chain gating."""

import httpx
import pytest

from app.providers import MySpeedPuzzling, UpstreamMatch, configured_upstreams

BARCODE = "4005556123456"

CARD = {
    "id": "018d0003-0000-0000-0000-000000000002",
    "name": "The  Bookshop",
    "alternative_name": None,
    "alternative_names": [],
    "manufacturer": {"id": "018d0002-0000-0000-0000-000000000001", "name": "Ravensburger"},
    "pieces_count": 1000,
    "image": "puzzles/ab/cd/box.jpg",
    "ean": BARCODE,
    "identification_number": None,
    "is_available": True,
    "is_approved": True,
    "statistics": {"solved_times": 41},
    "difficulty": None,
    "prediction": None,
    "solves": None,
    "artists": [],
}

BRANDS = {
    "count": 1,
    "brands": [
        {
            "id": "018d0002-0000-0000-0000-000000000001",
            "name": "Ravensburger",
            "slug": "ravensburger",
            "logo_url": "https://images.example.com/original/brands/ravensburger.png",
            "puzzles_count": 900,
        }
    ],
}


def _routes(requests: list[str]) -> httpx.MockTransport:
    """/api/v1/puzzles answers the card, /api/v1/brands the logo list; every
    hit is recorded so the tests can assert what was (not) asked."""

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.path)
        if request.url.path.endswith("/api/v1/puzzles"):
            return httpx.Response(200, json={"count": 1, "total": 1, "puzzles": [CARD]})
        return httpx.Response(200, json=BRANDS)

    return httpx.MockTransport(handler)


def _settings(monkeypatch, *, token: str = "msp_pat_" + "1" * 48, image_base: str = "") -> None:
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "msp_token", token, raising=False)
    monkeypatch.setattr(get_settings(), "msp_base_url", "https://msp.example.com", raising=False)
    monkeypatch.setattr(get_settings(), "msp_image_base", image_base, raising=False)


async def test_maps_the_card(monkeypatch):
    _settings(monkeypatch)
    requests: list[str] = []
    match = await MySpeedPuzzling().lookup(BARCODE, httpx.AsyncClient(transport=_routes(requests)))
    assert match == UpstreamMatch(
        brand="Ravensburger",
        title="The Bookshop",  # clean_title collapses the stray spacing
        piece_count=1000,  # exact, not parsed from the title
        image_url="https://images.example.com/original/puzzles/ab/cd/box.jpg",
        source="myspeedpuzzling",
    )


async def test_token_and_ean_query_parameters(monkeypatch):
    _settings(monkeypatch)
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(request.headers)
        if request.url.path.endswith("/api/v1/puzzles"):
            seen["url"] = str(request.url)
        return httpx.Response(200, json={"count": 1, "puzzles": [CARD]})

    await MySpeedPuzzling().lookup(
        BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(handler))
    )
    assert seen["authorization"] == f"Token msp_pat_{'1' * 48}"
    assert "ean=4005556123456" in seen["url"]


@pytest.mark.parametrize("barcode", ["12345", "123456789012345", "400555612345A"])
async def test_non_ean_barcodes_are_not_asked(monkeypatch, barcode):
    _settings(monkeypatch)
    requests: list[str] = []

    match = await MySpeedPuzzling().lookup(barcode, httpx.AsyncClient(transport=_routes(requests)))
    assert match is None
    assert requests == []


async def test_unknown_barcode_is_none(monkeypatch):
    _settings(monkeypatch)
    body = {"count": 0, "total": 0, "page": 1, "limit": 20, "has_more": False, "puzzles": []}
    match = await MySpeedPuzzling().lookup(
        BARCODE,
        httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=body))),
    )
    assert match is None


async def test_prefers_the_approved_card(monkeypatch):
    _settings(monkeypatch)
    unapproved = dict(CARD, id="other", name="Wrong Edition", is_approved=False)
    body = {"count": 2, "puzzles": [unapproved, CARD]}
    match = await MySpeedPuzzling().lookup(
        BARCODE,
        httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=body))),
    )
    assert match is not None
    assert match.title == "The Bookshop"


async def test_rate_limit_raises(monkeypatch):
    _settings(monkeypatch)
    response = httpx.Response(429, headers={"Retry-After": "17"})
    with pytest.raises(RuntimeError, match="retry after 17s"):
        await MySpeedPuzzling().lookup(
            BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(lambda r: response))
        )


@pytest.mark.parametrize("status", [401, 403])
async def test_auth_trouble_raises(monkeypatch, status):
    _settings(monkeypatch)
    response = httpx.Response(status)
    with pytest.raises(RuntimeError, match="rejected the token"):
        await MySpeedPuzzling().lookup(
            BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(lambda r: response))
        )


async def test_image_host_derived_once_then_cached(monkeypatch):
    _settings(monkeypatch)
    requests: list[str] = []
    async with httpx.AsyncClient(transport=_routes(requests)) as client:
        await MySpeedPuzzling().lookup(BARCODE, client)
        await MySpeedPuzzling().lookup(BARCODE, client)  # fresh instance, cached host
    assert requests.count("/api/v1/brands") == 1
    assert requests.count("/api/v1/puzzles") == 2


async def test_explicit_image_base_skips_the_derivation(monkeypatch):
    _settings(monkeypatch, image_base="https://cdn.example.com")
    requests: list[str] = []
    match = await MySpeedPuzzling().lookup(BARCODE, httpx.AsyncClient(transport=_routes(requests)))
    assert match is not None
    assert match.image_url == "https://cdn.example.com/original/puzzles/ab/cd/box.jpg"
    assert requests == ["/api/v1/puzzles"]


async def test_card_without_image_omits_it(monkeypatch):
    _settings(monkeypatch)
    requests: list[str] = []
    card = dict(CARD, image=None)

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request.url.path)
        return httpx.Response(200, json={"count": 1, "puzzles": [card]})

    match = await MySpeedPuzzling().lookup(
        BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(handler))
    )
    assert match is not None
    assert match.image_url is None
    assert requests == ["/api/v1/puzzles"]


async def test_chain_gates_on_token(monkeypatch):
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "msp_token", "", raising=False)
    assert all(not isinstance(upstream, MySpeedPuzzling) for upstream in configured_upstreams())

    _settings(monkeypatch)
    chain = configured_upstreams()
    assert [u.name for u in chain] == ["myspeedpuzzling", "upcitemdb"]  # leads when set
