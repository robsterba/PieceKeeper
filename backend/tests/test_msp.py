"""MySpeedPuzzling import (v0.15): token link, preview mapping, and the
import — every external HTTP call is canned (the client functions are
monkeypatched; the real HTTP adapter is unit-tested against MockTransport
separately, and the e2e stack exercises the built-in fixture API). Every
test uses its own invited user: link state and imported completions must
not leak between tests.
"""

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

from app.core.app import create_app
from app.core.config import get_settings
from app.modules.msp import client as msp_client
from app.modules.msp.client import MspTokenRejected, MspUnavailable
from app.modules.msp.fixture import BRANDS, FIXTURE_TOKEN, ME, RESULTS
from tests.conftest import add_item, bearer, invited_user, personal_workspace

TOKEN = "msp_pat_" + "1" * 48
IMAGE_BASE = "https://images.example.com"


@pytest.fixture(autouse=True)
def no_real_msp(monkeypatch):
    """Any MSP HTTP that escapes the mocks must hit a closed port, never the
    real site — and the derived-image-host cache must not leak between tests."""
    monkeypatch.setenv("MSP_BASE_URL", "http://127.0.0.1:9")
    get_settings.cache_clear()
    msp_client._IMAGE_BASES.clear()
    yield
    get_settings.cache_clear()


# ---- The canned remote ------------------------------------------------------


def _result(
    time_id: str,
    puzzle_name: str,
    manufacturer_name: str,
    pieces_count: int,
    *,
    time_seconds: int | None,
    finished_at: str,
    team_name: str | None = None,
    comment: str | None = None,
    pieces_placed: int | None = None,
) -> dict:
    return {
        "time_id": time_id,
        "puzzle_name": puzzle_name,
        "manufacturer_name": manufacturer_name,
        "pieces_count": pieces_count,
        "time_seconds": time_seconds,
        "finished_at": finished_at,
        "comment": comment,
        "team_name": team_name,
        "puzzle_image": f"puzzles/fixture/{time_id}.jpg",
        "pieces_placed": pieces_placed,
    }


CANNED_RESULTS = {
    "solo": [
        _result(
            "t-solo-timed",
            "Cobblestone Harbor",
            "Ravensburger",
            1000,
            time_seconds=3600,
            finished_at="2026-01-10T15:00:00+00:00",
            comment="First time at the harbor",
        ),
        _result(
            "t-solo-relax",
            "Winter Village",
            "Cobble Hill",
            750,
            time_seconds=None,  # a relax solve: untimed
            finished_at="2025-12-24T19:30:00+00:00",
        ),
        _result(
            "t-solo-unfinished",
            "Jumbo Challenge",
            "Jumbo",
            2000,
            time_seconds=None,
            finished_at="2026-02-01T12:00:00+00:00",
            pieces_placed=800,
        ),
    ],
    "duo": [
        _result(
            "t-duo",
            "Sunny Meadow",
            "Educa",
            500,
            time_seconds=1200,
            finished_at="2026-01-20T18:00:00+00:00",
            team_name="Table Two",
        ),
    ],
    "team": [],
}


@pytest.fixture
def msp_remote(monkeypatch):
    """Can MySpeedPuzzling behind the client functions; ``reject`` flips the
    /me answer to a 401-style refusal."""
    state = {"reject": False, "results": CANNED_RESULTS}

    async def fetch_me(token, transport=None):
        if state["reject"]:
            raise MspTokenRejected("MySpeedPuzzling rejected the token (HTTP 401)")
        return ME

    async def fetch_results(token, result_type, transport=None):
        return state["results"][result_type]

    async def fetch_image_base(token, transport=None):
        return IMAGE_BASE

    monkeypatch.setattr(msp_client, "fetch_me", fetch_me)
    monkeypatch.setattr(msp_client, "fetch_results", fetch_results)
    monkeypatch.setattr(msp_client, "fetch_image_base", fetch_image_base)
    return state


async def _new_user(api, admin, prefix: str) -> dict:
    user = await invited_user(api, admin, prefix, "password123")
    return user


async def _link(api, tokens: dict) -> None:
    response = await api.put("/api/v1/msp/token", headers=bearer(tokens), json={"token": TOKEN})
    assert response.status_code == 200, response.text


async def _import(api, tokens: dict, payload: dict) -> dict:
    response = await api.post("/api/v1/msp/import", headers=bearer(tokens), json=payload)
    assert response.status_code == 200, response.text
    return response.json()


# ---- Link management --------------------------------------------------------


async def test_status_before_linking(api, admin):
    user = await _new_user(api, admin, "mspstatus")
    response = await api.get("/api/v1/msp", headers=bearer(user["tokens"]))
    assert response.status_code == 200
    assert response.json() == {
        "linked": False,
        "token_masked": None,
        "account_name": None,
        "imported_completions": 0,
        "last_import_at": None,
    }


async def test_save_token_stores_and_masks(api, admin, msp_remote):
    user = await _new_user(api, admin, "msplink")
    response = await api.put(
        "/api/v1/msp/token", headers=bearer(user["tokens"]), json={"token": TOKEN}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["linked"] is True
    assert body["account_name"] == "Fixture Puzzler"
    assert TOKEN[:20] not in str(body)  # only the mask ever leaves the API

    status = (await api.get("/api/v1/msp", headers=bearer(user["tokens"]))).json()
    assert status["linked"] is True
    assert status["token_masked"].startswith("msp_pat_")
    assert TOKEN not in status["token_masked"]


async def test_rejected_token_is_not_stored(api, admin, msp_remote):
    user = await _new_user(api, admin, "msprej")
    msp_remote["reject"] = True
    response = await api.put(
        "/api/v1/msp/token", headers=bearer(user["tokens"]), json={"token": "msp_pat_bad"}
    )
    assert response.status_code == 400
    status = (await api.get("/api/v1/msp", headers=bearer(user["tokens"]))).json()
    assert status["linked"] is False


async def test_unlink_keeps_imports(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspunlink")
    await _link(api, user["tokens"])
    report = await _import(api, user["tokens"], {"time_ids": ["t-solo-timed"]})
    assert report["imported"] == 1

    response = await api.delete("/api/v1/msp/token", headers=bearer(user["tokens"]))
    assert response.status_code == 204
    status = (await api.get("/api/v1/msp", headers=bearer(user["tokens"]))).json()
    assert status["linked"] is False
    assert status["imported_completions"] == 1  # provenance survives


async def test_link_requires_auth(api):
    assert (await api.get("/api/v1/msp")).status_code == 401


# ---- Preview ----------------------------------------------------------------


async def test_preview_maps_rows_and_flags(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspprev")
    await _link(api, user["tokens"])
    workspace = await personal_workspace(api, user["tokens"])

    response = await api.post(
        "/api/v1/msp/results/preview", headers=bearer(user["tokens"]), json={}
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["workspace_id"] == workspace["id"]
    assert body["account_name"] == "Fixture Puzzler"
    assert body["total"] == 4
    assert body["importable"] == 3  # the unfinished round is not importable
    assert body["already_imported"] == 0
    assert body["skipped"] == 1

    by_id = {row["time_id"]: row for row in body["rows"]}
    timed = by_id["t-solo-timed"]
    assert timed["importable"] is True
    assert timed["puzzle_name"] == "Cobblestone Harbor"
    assert timed["time_seconds"] == 3600
    assert timed["finished_at"] == "2026-01-10"
    assert timed["image_url"] == f"{IMAGE_BASE}/original/puzzles/fixture/t-solo-timed.jpg"
    assert timed["in_collection"] is False

    unfinished = by_id["t-solo-unfinished"]
    assert unfinished["importable"] is False
    assert unfinished["reason"] == "unfinished competition round"


async def test_preview_marks_puzzles_already_in_collection(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspprev2")
    await _link(api, user["tokens"])
    await add_item(
        api,
        user["tokens"],
        {"brand": "Ravensburger", "title": "Cobblestone Harbor", "piece_count": 1000},
    )
    body = (
        await api.post("/api/v1/msp/results/preview", headers=bearer(user["tokens"]), json={})
    ).json()
    by_id = {row["time_id"]: row for row in body["rows"]}
    assert by_id["t-solo-timed"]["in_collection"] is True
    assert by_id["t-solo-relax"]["in_collection"] is False


async def test_preview_requires_link(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspnolink")
    response = await api.post(
        "/api/v1/msp/results/preview", headers=bearer(user["tokens"]), json={}
    )
    assert response.status_code == 409


# ---- Import -----------------------------------------------------------------


async def test_import_creates_completions_and_dedupes(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspimp")
    await _link(api, user["tokens"])
    ids = ["t-solo-timed", "t-solo-relax", "t-duo"]

    report = await _import(api, user["tokens"], {"time_ids": ids, "mode": "speed"})
    assert report["imported"] == 3
    # Puzzles may already exist in the shared community catalog (another
    # test's import created one) — convergence is the point, not creation.
    assert 0 <= report["created_puzzles"] <= 3
    assert report["created_items"] == 3  # this workspace gets all three copies
    assert report["skipped"] == []

    completions = (await api.get("/api/v1/completions", headers=bearer(user["tokens"]))).json()
    assert len(completions) == 3

    timed = next(c for c in completions if c["notes"] == "First time at the harbor")
    assert timed["active_seconds"] == 3600
    assert timed["mode"] == "speed"  # the chosen tag for timed results
    assert timed["group_size"] == 1
    assert timed["piece_count"] == 1000

    relax = next(c for c in completions if c["piece_count"] == 750)
    assert relax["active_seconds"] == 0
    assert relax["mode"] == "casual"  # untimed is always casual
    assert relax["pieces_per_minute"] == 0.0

    duo = next(c for c in completions if c["piece_count"] == 500)
    assert duo["group_size"] == 2
    assert duo["notes"] == "team: Table Two"

    # Items landed in the importer's workspace as completed copies. The raw
    # list spans every workspace the user belongs to (admin's included), so
    # filter to the importer's own.
    mine = await personal_workspace(api, user["tokens"])
    items = (await api.get("/api/v1/collection/items", headers=bearer(user["tokens"]))).json()
    my_items = [item for item in items["items"] if item["workspace_id"] == mine["id"]]
    assert {item["status"] for item in my_items} == {"completed"}
    assert len(my_items) == 3

    # Re-importing the same results is a no-op.
    again = await _import(api, user["tokens"], {"time_ids": ids, "mode": "speed"})
    assert again["imported"] == 0
    assert again["skipped_already_imported"] == 3

    status = (await api.get("/api/v1/msp", headers=bearer(user["tokens"]))).json()
    assert status["imported_completions"] == 3
    assert status["last_import_at"] is not None

    # The preview agrees: nothing left to import.
    preview = (
        await api.post("/api/v1/msp/results/preview", headers=bearer(user["tokens"]), json={})
    ).json()
    assert preview["importable"] == 0
    assert preview["already_imported"] == 3
    assert all(row["already_imported"] for row in preview["rows"] if row["importable"])


async def test_import_skips_unfinished_and_unknown_ids(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspimp2")
    await _link(api, user["tokens"])
    report = await _import(api, user["tokens"], {"time_ids": ["t-solo-unfinished", "t-unknown"]})
    assert report["imported"] == 0
    reasons = {row["time_id"]: row["reason"] for row in report["skipped"]}
    assert reasons["t-solo-unfinished"] == "unfinished competition round"
    assert reasons["t-unknown"] == "not in your results"


async def test_import_reuses_collection_items(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspimp3")
    await _link(api, user["tokens"])
    await add_item(
        api,
        user["tokens"],
        {"brand": "Educa", "title": "Sunny Meadow", "piece_count": 500},
    )
    report = await _import(api, user["tokens"], {"time_ids": ["t-duo"]})
    assert report["imported"] == 1
    assert report["created_items"] == 0  # the existing copy carries the completion
    mine = await personal_workspace(api, user["tokens"])
    items = (await api.get("/api/v1/collection/items", headers=bearer(user["tokens"]))).json()
    # The list spans every workspace the user belongs to (admin's included);
    # only the importer's own workspace matters here.
    my_items = [item for item in items["items"] if item["workspace_id"] == mine["id"]]
    assert len(my_items) == 1


async def test_import_skips_wishlist_copies(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspimp4")
    await _link(api, user["tokens"])
    await add_item(
        api,
        user["tokens"],
        {"brand": "Ravensburger", "title": "Cobblestone Harbor", "piece_count": 1000},
        status="wishlist",
    )
    report = await _import(api, user["tokens"], {"time_ids": ["t-solo-timed"]})
    assert report["imported"] == 0
    assert report["skipped"][0]["reason"] == "puzzle is on a wishlist or traded away"


async def test_import_rejects_foreign_workspace(api, admin, msp_remote):
    user = await _new_user(api, admin, "mspimp5")
    other = await _new_user(api, admin, "mspother")
    foreign = await personal_workspace(api, other["tokens"])
    await _link(api, user["tokens"])
    response = await api.post(
        "/api/v1/msp/import",
        headers=bearer(user["tokens"]),
        json={"time_ids": ["t-solo-timed"], "workspace_id": foreign["id"]},
    )
    assert response.status_code == 403


async def test_import_into_shared_workspace(api, admin, msp_remote):
    """The family case: results land in the household catalog."""
    user = await _new_user(api, admin, "mspimp6")
    response = await api.post(
        "/api/v1/workspaces", headers=bearer(user["tokens"]), json={"name": "Family"}
    )
    assert response.status_code == 201
    family = response.json()

    await _link(api, user["tokens"])
    report = await _import(
        api, user["tokens"], {"time_ids": ["t-solo-timed"], "workspace_id": family["id"]}
    )
    assert report["imported"] == 1

    body = (await api.get("/api/v1/collection/items", headers=bearer(user["tokens"]))).json()
    family_items = [item for item in body["items"] if item["workspace_id"] == family["id"]]
    assert len(family_items) == 1
    assert family_items[0]["puzzle"]["title"] == "Cobblestone Harbor"


# ---- The HTTP adapter (MockTransport) ---------------------------------------


def _transport(handler) -> httpx.MockTransport:
    return httpx.MockTransport(handler)


async def test_client_sends_token_and_parses_me():
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(request.headers)
        return httpx.Response(200, json={"name": "Rob", "code": "R-1"})

    me = await msp_client.fetch_me(TOKEN, _transport(handler))
    assert seen["authorization"] == f"Token {TOKEN}"
    assert me["name"] == "Rob"


async def test_client_maps_auth_and_outage():
    def rejected(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401)

    def broken(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503)

    def unreachable(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route")

    with pytest.raises(MspTokenRejected):
        await msp_client.fetch_me(TOKEN, _transport(rejected))
    with pytest.raises(MspUnavailable):
        await msp_client.fetch_me(TOKEN, _transport(broken))
    with pytest.raises(MspUnavailable):
        await msp_client.fetch_me(TOKEN, _transport(unreachable))


async def test_client_image_base_derivation():
    brands = {"brands": [{"logo_url": f"{IMAGE_BASE}/original/brands/r.png"}]}
    base = await msp_client.fetch_image_base(
        TOKEN, _transport(lambda r: httpx.Response(200, json=brands))
    )
    assert base == IMAGE_BASE
    # A result image becomes a full URL; a missing base keeps it None.
    expected = f"{IMAGE_BASE}/original/puzzles/x/box.jpg"
    assert msp_client.public_image_url(base, "puzzles/x/box.jpg") == expected
    assert msp_client.public_image_url(None, "puzzles/x/box.jpg") is None
    assert msp_client.public_image_url(base, None) is None
    assert (
        msp_client.public_image_url(base, "https://cdn.example/x.jpg")
        == "https://cdn.example/x.jpg"
    )


def test_finish_date_keeps_the_puzzlers_day():
    """23:40 at UTC-5 is the next UTC day — the solve stays on the local day."""
    assert str(msp_client.finish_date("2026-01-10T23:40:00-05:00")) == "2026-01-10"
    assert msp_client.finish_date(None) is None
    assert msp_client.finish_date("not-a-date") is None


# ---- The e2e fixture API ----------------------------------------------------


async def test_fixture_api_serves_when_enabled(monkeypatch):
    monkeypatch.setenv("MSP_FIXTURE_ENABLED", "true")
    get_settings.cache_clear()
    try:
        app = create_app()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            ok = await c.get(
                "/msp-fixture/api/v1/me",
                headers={"Authorization": f"Token {FIXTURE_TOKEN}"},
            )
            assert ok.status_code == 200
            assert ok.json()["name"] == "Fixture Puzzler"
            bad = await c.get("/msp-fixture/api/v1/me", headers={"Authorization": "Token nope"})
            assert bad.status_code == 401
            solo = await c.get(
                "/msp-fixture/api/v1/me/results",
                params={"type": "solo"},
                headers={"Authorization": f"Token {FIXTURE_TOKEN}"},
            )
            assert solo.status_code == 200
            assert solo.json()["count"] == len(RESULTS["solo"])
            logo = await c.get(
                "/msp-fixture/api/v1/brands",
                headers={"Authorization": f"Token {FIXTURE_TOKEN}"},
            )
            assert logo.json() == BRANDS
    finally:
        get_settings.cache_clear()
