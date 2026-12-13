"""End-to-end sidecar behavior over ASGI: corpus hits, upstream fan-out, miss cache."""

from pathlib import Path

from app.models import Corpus
from app.providers import UpstreamMatch

FIXTURE = Path(__file__).parents[1] / "fixtures" / "sample-corpus.tsv"


async def _import_sample(session_maker):
    from app.importer import import_tsv

    async with session_maker() as session:
        return await import_tsv(session, str(FIXTURE))


def _fake_upstreams(monkeypatch, upstreams):
    from app import main

    monkeypatch.setattr(main, "configured_upstreams", lambda: upstreams)


class FakeUpstream:
    def __init__(self, match: UpstreamMatch | None):
        self.match = match
        self.calls = 0

    async def lookup(self, barcode: str, client) -> UpstreamMatch | None:  # type: ignore[no-untyped-def]
        self.calls += 1
        return self.match


async def test_corpus_hit_answers_without_upstreams(client, monkeypatch):
    from app.db import get_sessions

    stats = await _import_sample(get_sessions())
    assert stats.imported == 4  # the Dove row is not a puzzle
    _fake_upstreams(monkeypatch, [])

    response = await client.get("/api/barcode/4009991234567")
    assert response.status_code == 200
    body = response.json()
    assert body["brand"] == "Ravensburger"
    assert "Sunset" in body["title"]
    assert body["piece_count"] == 1000
    assert body["source"] == "uhtt"

    # No piece count in the title -> 0, PieceKeeper lets the user fix it.
    sweet = await client.get("/api/barcode/4009992223333")
    assert sweet.json()["piece_count"] == 0


async def test_non_puzzle_rows_are_filtered_out(client):
    response = await client.get("/api/barcode/4009994445555")
    assert response.status_code == 404


async def test_unknown_barcode_records_a_cached_miss(client, monkeypatch):
    from app.db import get_sessions

    answer = UpstreamMatch(
        brand="Springbok",
        title="Springbok Puzzle 1000 pcs",
        piece_count=1000,
        image_url=None,
        source="upcitemdb",
    )
    late = FakeUpstream(answer)
    # The first ask: an upstream is configured but does not know the barcode
    # yet — a definitive miss, which the cache remembers.
    _fake_upstreams(monkeypatch, [FakeUpstream(None)])

    assert (await client.get("/api/barcode/4901234567890")).status_code == 404

    # The upstream now knows it — but the miss cache protects the quota.
    _fake_upstreams(monkeypatch, [late])
    assert (await client.get("/api/barcode/4901234567890")).status_code == 404
    assert late.calls == 0

    async with get_sessions()() as session:
        assert (await session.get(Corpus, "4901234567890")) is None


async def test_upstream_hit_is_cached_into_the_corpus(client, monkeypatch):
    from app.db import get_sessions

    answer = UpstreamMatch(
        brand="Springbok",
        title="Springbok Puzzle 1000 pcs",
        piece_count=1000,
        image_url="https://img.example/box.jpg",
        source="upcitemdb",
    )
    upstream = FakeUpstream(answer)
    _fake_upstreams(monkeypatch, [upstream])

    response = await client.get("/api/barcode/4901234567890")
    assert response.status_code == 200
    assert response.json()["source"] == "upcitemdb"
    assert upstream.calls == 1

    # Second lookup answers from the corpus: the upstream is not asked again.
    assert (await client.get("/api/barcode/4901234567890")).json()["brand"] == "Springbok"
    assert upstream.calls == 1

    async with get_sessions()() as session:
        row = await session.get(Corpus, "4901234567890")
        assert row is not None
        assert row.source == "upcitemdb"


async def test_flaky_upstream_is_a_miss_without_caching(client, monkeypatch):
    class Broken:
        name = "broken"

        async def lookup(self, barcode: str, client) -> UpstreamMatch | None:  # type: ignore[no-untyped-def]
            raise RuntimeError("network down")

    answer = UpstreamMatch(
        brand="Buffalo",
        title="Buffalo Games Puzzle 1000 pcs",
        piece_count=1000,
        image_url=None,
        source="upcitemdb",
    )
    _fake_upstreams(monkeypatch, [Broken(), FakeUpstream(answer)])

    # The broken upstream is skipped, the next one answers.
    response = await client.get("/api/barcode/4905551234567")
    assert response.status_code == 200
    assert response.json()["brand"] == "Buffalo"


async def test_all_upstreams_down_leaves_the_barcode_retryable(client, monkeypatch):
    """A rate-limited or unreachable upstream answered nothing: record no
    miss, so the next scan can ask again (rate limits reset daily)."""
    from app.db import get_sessions
    from app.models import Miss

    class Broken:
        name = "broken"

        async def lookup(self, barcode: str, client) -> UpstreamMatch | None:  # type: ignore[no-untyped-def]
            raise RuntimeError("network down")

    _fake_upstreams(monkeypatch, [Broken()])

    assert (await client.get("/api/barcode/4907771234567")).status_code == 404
    async with get_sessions()() as session:
        assert (await session.get(Miss, "4907771234567")) is None

    # And when an upstream later answers, the lookup succeeds.
    answer = UpstreamMatch(
        brand="Springbok",
        title="Springbok Puzzle 1000 pcs",
        piece_count=1000,
        image_url=None,
        source="upcitemdb",
    )
    _fake_upstreams(monkeypatch, [FakeUpstream(answer)])
    assert (await client.get("/api/barcode/4907771234567")).status_code == 200


async def test_health_and_stats(client):
    from app.db import get_sessions

    await _import_sample(get_sessions())
    health = (await client.get("/health")).json()
    assert health["status"] == "ok"
    assert health["corpus"] == 4

    stats = (await client.get("/api/stats")).json()
    assert stats["corpus"] == 4
    assert stats["by_source"] == {"uhtt": 4}


async def test_status_reports_the_upstream_chain(client, monkeypatch):
    """The main app's integrations card asks this instead of guessing from
    env vars: the sidecar itself says which upstreams are active."""
    from app.config import get_settings
    from app.db import get_sessions

    await _import_sample(get_sessions())

    monkeypatch.setattr(get_settings(), "eandb_key", "", raising=False)
    monkeypatch.setattr(get_settings(), "msp_token", "", raising=False)
    body = (await client.get("/api/status")).json()
    assert body["upstreams"] == [
        {"name": "myspeedpuzzling", "configured": False},
        {"name": "upcitemdb", "configured": True},
        {"name": "eandb", "configured": False},
    ]
    assert body["corpus"] == 4
    assert body["misses"] == 0
    assert body["by_source"] == {"uhtt": 4}

    monkeypatch.setattr(get_settings(), "eandb_key", "some-jwt", raising=False)
    body = (await client.get("/api/status")).json()
    assert body["upstreams"][2] == {"name": "eandb", "configured": True}

    monkeypatch.setattr(get_settings(), "msp_token", "msp_pat_token", raising=False)
    body = (await client.get("/api/status")).json()
    assert body["upstreams"][0] == {"name": "myspeedpuzzling", "configured": True}
