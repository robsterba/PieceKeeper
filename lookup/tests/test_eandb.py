"""The real EanDb adapter against a mocked transport: JWT bearer header,
the v2 ProductResponse mapping, and the chain gating."""

import httpx
import pytest

from app.providers import EanDb, UpstreamMatch, configured_upstreams

BARCODE = "4005556123456"

HIT = {
    "balance": 249,
    "product": {
        "barcode": BARCODE,
        "titles": {"en": "Ravensburger The Bookshop 1000 Piece Puzzle"},
        "categories": [{"id": "12", "titles": {"en": "Toys & Games"}}],
        "manufacturer": {"id": None, "titles": {"en": "Ravensburger"}, "wikidataId": None},
        "images": [{"url": "https://images.example.com/bookshop.jpg", "isCatalog": True}],
        "metadata": {},
    },
}


async def test_maps_structured_product(monkeypatch):
    from app.config import get_settings

    monkeypatch.setenv("LOOKUP_EANDB_KEY", "jwt-token")
    get_settings.cache_clear()
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(request.headers)
        return httpx.Response(200, json=HIT)

    match = await EanDb().lookup(BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    assert seen.get("authorization") == "Bearer jwt-token"
    assert match == UpstreamMatch(
        brand="Ravensburger",
        title="Ravensburger The Bookshop 1000 Piece Puzzle",
        piece_count=1000,
        image_url="https://images.example.com/bookshop.jpg",
        source="eandb",
    )


async def test_locale_falls_back_to_first_title(monkeypatch):
    body = {
        "product": {
            "titles": {"de": "Ravensburger Der Buchladen 1000 Teile"},
            "manufacturer": {"titles": {"de": "Ravensburger"}},
            "images": [],
        }
    }
    match = await EanDb().lookup(
        BARCODE,
        httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=body))),
    )
    assert match is not None
    assert match.title == "Ravensburger Der Buchladen 1000 Teile"
    assert match.piece_count == 1000  # "1000 Teile" parses from the title
    assert match.image_url is None


async def test_unknown_barcode_is_none():
    response = httpx.Response(404, json={"error": "not found"})
    match = await EanDb().lookup(
        BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(lambda r: response))
    )
    assert match is None


@pytest.mark.parametrize("status", [402, 403])
async def test_quota_and_auth_trouble_raise(monkeypatch, status):
    from app.config import get_settings

    monkeypatch.setenv("LOOKUP_EANDB_KEY", "jwt-token")
    get_settings.cache_clear()
    response = httpx.Response(status, json={"error": "no balance"})
    with pytest.raises(httpx.HTTPStatusError):
        await EanDb().lookup(
            BARCODE, httpx.AsyncClient(transport=httpx.MockTransport(lambda r: response))
        )


async def test_titleless_product_is_none():
    body = {"product": {"titles": {}, "manufacturer": None, "images": []}}
    match = await EanDb().lookup(
        BARCODE,
        httpx.AsyncClient(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=body))),
    )
    assert match is None


async def test_chain_gates_on_key(monkeypatch):
    from app.config import get_settings

    monkeypatch.delenv("LOOKUP_EANDB_KEY", raising=False)
    get_settings.cache_clear()
    assert all(not isinstance(upstream, EanDb) for upstream in configured_upstreams())

    monkeypatch.setenv("LOOKUP_EANDB_KEY", "jwt-token")
    get_settings.cache_clear()
    chain = configured_upstreams()
    assert isinstance(chain[-1], EanDb)  # behind the keyless free tier
    assert [u.name for u in chain] == ["upcitemdb", "eandb"]
