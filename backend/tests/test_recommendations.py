"""Recommendations (plan §12 Phase 5): pure heuristics with deterministic seeds,
the API endpoint (auth, scoping, shape), the §14 sponsored/source contract,
the narrative cache upsert, and the completion.logged event hook.

Conventions held here (same as the rest of the suite): tests that mutate
collection state use fresh invited users — items default to the inviter's
own personal workspace — so admin's workspace stays virgin for later
files, and task modules are imported lazily so the procrastinate connector
binds to the testcontainer DSN, not the collection-time default.
"""

import logging
import uuid
from collections import Counter
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from sqlalchemy import select

from app.core.db import get_session_factory
from app.core.events import bus
from app.modules.catalog.schemas import PuzzleOut
from app.modules.recommendations import service
from app.modules.recommendations.models import RecommendationNarrative
from app.modules.recommendations.providers import (
    NarrativeError,
    OpenAICompatProvider,
    configured_provider,
)
from app.modules.recommendations.service import (
    Candidate,
    HistoryRow,
    _signals,
    build_profile,
    rank_candidates,
)
from tests.conftest import add_item, bearer, invited_user, log_completion

PASSWORD = "puzzlelover123"


class FakeNarrativeProvider:
    """Deterministic stand-in (mirrors the lookup tests' FakeProvider)."""

    model = "fake-model"

    def __init__(self, text: str = "Top pick next.") -> None:
        self.text = text
        self.prompts: list[str] = []

    async def generate(self, system: str, prompt: str) -> str:
        self.prompts.append(prompt)
        return self.text


# ---- Pure heuristics (deterministic seeds; the Phase 5 test focus) ----------


def _history(
    brand: str = "Ravensburger",
    pieces: int = 1000,
    artist: str | None = None,
    rating: int | None = None,
    days_ago: int = 0,
) -> HistoryRow:
    return HistoryRow(
        brand=brand,
        artist=artist,
        piece_count=pieces,
        rating=rating,
        finished_at=datetime(2026, 12, 1, tzinfo=UTC) - timedelta(days=days_ago),
        completion_id=uuid.uuid4(),
    )


def _candidate(
    brand: str = "Ravensburger",
    pieces: int = 1000,
    status: str = "wishlist",
    artist: str | None = None,
    item_id: uuid.UUID | None = None,
) -> Candidate:
    puzzle = PuzzleOut(
        id=uuid.uuid4(),
        barcode=None,
        brand=brand,
        title=f"{brand} No. 1",
        piece_count=pieces,
        artist=artist,
        dimensions=None,
        image_url=None,
        source="user",
        verified=False,
        verified_at=None,
        verified_by_user_id=None,
        workspace_id=None,
    )
    return Candidate(
        item_id=item_id or uuid.uuid4(),
        status=status,
        puzzle=puzzle,
        created_at=datetime(2026, 12, 1, tzinfo=UTC),
    )


def test_build_profile_counts_and_last_brand():
    profile = build_profile(
        [
            _history(brand="A", days_ago=0),
            _history(brand="B", days_ago=1),
            _history(brand="A", days_ago=2, artist="Kim Wiggins"),
        ]
    )
    assert profile.completions == 3
    assert profile.last_brand == "A"  # newest row first
    assert profile.brand_counts == Counter({"A": 2, "B": 1})
    assert profile.artist_counts == Counter({"Kim Wiggins": 1})
    assert profile.median_pieces == 1000
    assert profile.brand_joy("A") is None  # nothing rated yet


def test_build_profile_empty_history():
    profile = build_profile([])
    assert profile.completions == 0
    assert profile.last_brand is None
    assert profile.median_pieces is None
    assert profile.brand_joy("Ravensburger") is None


def test_rank_prefers_brand_affinity():
    profile = build_profile(
        [_history(brand="Ravensburger"), _history(brand="Ravensburger"), _history(brand="Gibsons")]
    )
    rav = _candidate(brand="Ravensburger", status="unopened")
    gib = _candidate(brand="Gibsons", status="unopened")
    ranked = rank_candidates(profile, [gib, rav], limit=2)
    assert ranked[0].item_id == rav.item_id
    assert ranked[0].score > ranked[1].score
    assert "Ravensburger" in ranked[0].reason


def test_rank_wishlist_boost():
    wish = _candidate(status="wishlist")
    shelf = _candidate(status="unopened")
    ranked = rank_candidates(build_profile([]), [shelf, wish], limit=2)
    assert ranked[0].item_id == wish.item_id
    assert ranked[0].score == 0.5


def test_rank_tiebreak_is_deterministic():
    ids = [uuid.UUID(int=3), uuid.UUID(int=1), uuid.UUID(int=2)]
    candidates = [_candidate(status="unopened", item_id=i) for i in ids]
    ranked = rank_candidates(build_profile([]), candidates, limit=3)
    assert [row.item_id for row in ranked] == sorted(ids)


def test_rank_piece_fit_near_median_wins():
    profile = build_profile([_history(pieces=1000), _history(pieces=1000)])
    near = _candidate(brand="X", pieces=1000, status="unopened")
    far = _candidate(brand="X", pieces=3000, status="unopened")
    ranked = rank_candidates(profile, [far, near], limit=2)
    assert ranked[0].item_id == near.item_id
    assert ranked[0].score == 2.0
    assert ranked[1].score == 0.0  # no misleading reason for a poor fit
    assert ranked[1].reason == "A fresh change of pace for you"


def test_rank_artist_affinity():
    profile = build_profile([_history(artist="Kim"), _history(artist="Kim")])
    kim = _candidate(brand="Y", artist="Kim", status="unopened")
    anon = _candidate(brand="Y", status="unopened")
    ranked = rank_candidates(profile, [anon, kim], limit=2)
    assert ranked[0].item_id == kim.item_id
    assert "Kim" in ranked[0].reason


def test_rank_brand_joy_boost():
    """v0.16: the only difference between the profiles is two high Z ratings —
    the joy signal contributes exactly (5.0 - 3.0) / 2 * W_JOY = 1.0."""
    rated = build_profile([_history(brand="Z", rating=5), _history(brand="Z", rating=5)])
    unrated = build_profile([_history(brand="Z"), _history(brand="Z")])
    loved = _candidate(brand="Z", status="unopened")
    with_joy = rank_candidates(rated, [loved], limit=1)[0].score
    without_joy = rank_candidates(unrated, [loved], limit=1)[0].score
    assert with_joy == without_joy + 1.0


def test_rank_brand_joy_reason_names_it():
    """With brand share diluted and no Z streak, joy rides into the top-two
    reason lines."""
    # Newest first, per the build_profile contract.
    rows = [_history(brand=f"Filler{i}", days_ago=i) for i in range(8)]
    rows += [_history(brand="Z", rating=5, days_ago=9), _history(brand="Z", rating=4, days_ago=10)]
    profile = build_profile(rows)
    assert profile.brand_joy("Z") == 4.5
    loved = _candidate(brand="Z", status="unopened")
    ranked = rank_candidates(profile, [loved], limit=1)
    assert "you rate Z puzzles highly" in ranked[0].reason


def test_rank_brand_joy_needs_two_ratings_and_a_high_average():
    """One rating is an anecdote; a below-midpoint average earns no boost."""
    single = build_profile([_history(brand="Z", rating=5)])
    assert single.brand_joy("Z") is None
    loved = _candidate(brand="Z", status="unopened")
    assert all(key != "joy" for _w, key in _signals(single, loved))

    lukewarm = build_profile([_history(brand="Z", rating=2), _history(brand="Z", rating=3)])
    assert lukewarm.brand_joy("Z") == 2.5
    assert all(key != "joy" for _w, key in _signals(lukewarm, loved))


def test_rank_limit_caps_results():
    candidates = [_candidate(status="wishlist") for _ in range(5)]
    assert len(rank_candidates(build_profile([]), candidates, limit=2)) == 2


def test_rank_reason_names_top_two_signals():
    profile = build_profile([_history(brand="Ravensburger"), _history(brand="Ravensburger")])
    wish = _candidate(brand="Ravensburger", pieces=1000, status="wishlist")
    ranked = rank_candidates(profile, [wish], limit=1)
    assert ranked[0].score == 6.5  # brand 3.0 + streak 1.0 + pieces 2.0 + wishlist 0.5
    assert ranked[0].reason == (
        "You've finished 2 Ravensburger puzzles; it matches your usual 1000-1499 range"
    )


# ---- API endpoint ------------------------------------------------------------


async def test_recommendations_requires_auth(api):
    response = await api.get("/api/v1/recommendations")
    assert response.status_code == 401


async def test_seeded_history_ranks_brand_first(api, admin):
    puzzler = await invited_user(api, admin, "recseed", PASSWORD)
    tokens = puzzler["tokens"]
    for i in range(3):  # the seeded history: three Pomegranate Artesa finishes
        item = await add_item(
            api,
            tokens,
            puzzle={"brand": "Pomegranate Artesa", "title": f"Done {i}", "piece_count": 1000},
        )
        await log_completion(api, tokens, item["id"], finished_at=f"2026-11-0{i + 1}")
    wish = await add_item(
        api,
        tokens,
        puzzle={"brand": "Pomegranate Artesa", "title": "Wished-For Canal", "piece_count": 1000},
        status="wishlist",
    )
    shelf = await add_item(
        api,
        tokens,
        puzzle={"brand": "Gibsons", "title": "Shelf Dweller", "piece_count": 3000},
    )
    response = await api.get("/api/v1/recommendations?limit=20", headers=bearer(tokens))
    assert response.status_code == 200
    items = response.json()["items"]
    top = items[0]
    assert top["item_id"] == wish["id"]  # affinity + streak + fit + wishlist
    assert top["status"] == "wishlist"
    assert top["puzzle"]["brand"] == "Pomegranate Artesa"
    assert "Pomegranate Artesa" in top["reason"]
    assert top["sponsored"] is False  # §14 hooks: default contract values
    assert top["source"] == "heuristic"
    by_id = {item["item_id"]: item for item in items}
    assert wish["id"] in by_id
    assert by_id[shelf["id"]]["score"] < by_id[wish["id"]]["score"]
    assert response.json()["narrative"] is None  # no LLM configured


async def test_recommendations_scoped_to_memberships(api, admin):
    alice = await invited_user(api, admin, "recscopea", PASSWORD)
    bob = await invited_user(api, admin, "recscopeb", PASSWORD)
    alice_item = await add_item(
        api,
        alice["tokens"],
        puzzle={"brand": "Educa", "title": "Alice's Private", "piece_count": 500},
        status="wishlist",
    )
    bob_item = await add_item(
        api,
        bob["tokens"],
        puzzle={"brand": "Educa", "title": "Bob's Private", "piece_count": 500},
        status="wishlist",
    )
    alice_ids = {
        item["item_id"]
        for item in (
            await api.get("/api/v1/recommendations", headers=bearer(alice["tokens"]))
        ).json()["items"]
    }
    assert alice_item["id"] in alice_ids
    assert bob_item["id"] not in alice_ids  # Alice is not a member of Bob's workspace

    bob_ids = {
        item["item_id"]
        for item in (
            await api.get("/api/v1/recommendations", headers=bearer(bob["tokens"]))
        ).json()["items"]
    }
    assert bob_item["id"] in bob_ids
    assert alice_item["id"] not in bob_ids


async def test_recommendations_limit_param(api, admin):
    puzzler = await invited_user(api, admin, "reclimit", PASSWORD)
    tokens = puzzler["tokens"]
    for i in range(8):
        await add_item(
            api,
            tokens,
            puzzle={"brand": "Educa", "title": f"Limiter {i}", "piece_count": 500},
            status="wishlist",
        )
    default = (await api.get("/api/v1/recommendations", headers=bearer(tokens))).json()
    assert len(default["items"]) == 6  # default limit
    capped = (await api.get("/api/v1/recommendations?limit=2", headers=bearer(tokens))).json()
    assert len(capped["items"]) == 2
    invalid = await api.get("/api/v1/recommendations?limit=0", headers=bearer(tokens))
    assert invalid.status_code == 422


# ---- Narrative cache (worker service + event hook) ---------------------------


async def test_narrative_refresh_upserts_and_serves(api, admin):
    puzzler = await invited_user(api, admin, "recnarr", PASSWORD)
    tokens = puzzler["tokens"]
    item = await add_item(
        api,
        tokens,
        puzzle={"brand": "Pomegranate Artesa", "title": "Narrative Seed", "piece_count": 1000},
    )
    await log_completion(api, tokens, item["id"])
    await add_item(
        api,
        tokens,
        puzzle={"brand": "Pomegranate Artesa", "title": "Narrative Wish", "piece_count": 1000},
        status="wishlist",
    )
    user_id = uuid.UUID(puzzler["user"]["id"])
    provider = FakeNarrativeProvider("Start the wish next.")

    async with get_session_factory()() as session:
        await service.refresh_narrative(session, user_id, provider)
    assert provider.prompts, "the prompt should carry real material"
    assert "Narrative Wish" in provider.prompts[0]

    body = (await api.get("/api/v1/recommendations", headers=bearer(tokens))).json()
    assert body["narrative"]["text"] == "Start the wish next."
    assert body["narrative"]["model"] == "fake-model"

    async with get_session_factory()() as session:  # second refresh rewrites the row
        await service.refresh_narrative(session, user_id, FakeNarrativeProvider("Second take"))
        rows = (await session.execute(select(RecommendationNarrative))).scalars().all()
    assert len(rows) == 1  # upsert, not insert
    body = (await api.get("/api/v1/recommendations", headers=bearer(tokens))).json()
    assert body["narrative"]["text"] == "Second take"


async def test_completion_logged_defers_narrative_task(monkeypatch):
    deferred: list[dict] = []

    async def fake_defer(name, **kwargs):
        deferred.append({"name": name, **kwargs})

    monkeypatch.setattr("app.core.tasks.defer", fake_defer)
    user_id = str(uuid.uuid4())
    await bus.publish("completion.logged", {"user_id": user_id, "item_id": "x"})
    assert deferred == [{"name": service.NARRATIVE_TASK, "user_id": user_id}]


async def test_completion_logged_without_user_defers_nothing(monkeypatch):
    deferred: list[dict] = []

    async def fake_defer(name, **kwargs):
        deferred.append(kwargs)

    monkeypatch.setattr("app.core.tasks.defer", fake_defer)
    await bus.publish("completion.logged", {"item_id": "x"})
    assert deferred == []


def test_worker_registers_narrative_task():
    # Imported lazily on purpose: importing task modules at collection time
    # would bind the procrastinate connector before the test database exists.
    import app.worker  # noqa: F401  (register_tasks side effect)
    from app.core.tasks import procrastinate_app

    assert service.NARRATIVE_TASK in procrastinate_app.tasks


# ---- Narrative providers -----------------------------------------------------


async def test_openai_compat_provider_posts_chat_completion():
    captured: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("Authorization")
        captured["body"] = request.read()
        return httpx.Response(200, json={"choices": [{"message": {"content": " Go build it. "}}]})

    provider = OpenAICompatProvider(
        "http://rxps:11434/v1",
        "llama3.2",
        api_key="sk-test",
        transport=httpx.MockTransport(handler),
    )
    text = await provider.generate("be concise", "pick one")
    assert text == "Go build it."
    assert captured["url"] == "http://rxps:11434/v1/chat/completions"
    assert captured["auth"] == "Bearer sk-test"
    import json

    body = json.loads(captured["body"])
    assert body["model"] == "llama3.2"
    assert body["messages"][1]["content"] == "pick one"


async def test_openai_compat_provider_server_error_raises():
    provider = OpenAICompatProvider(
        "http://rxps:11434/v1",
        "llama3.2",
        transport=httpx.MockTransport(lambda request: httpx.Response(500)),
    )
    with pytest.raises(NarrativeError):
        await provider.generate("s", "p")


async def test_openai_compat_provider_empty_content_raises():
    provider = OpenAICompatProvider(
        "http://rxps:11434/v1",
        "llama3.2",
        transport=httpx.MockTransport(
            lambda request: httpx.Response(200, json={"choices": [{"message": {"content": ""}}]})
        ),
    )
    with pytest.raises(NarrativeError):
        await provider.generate("s", "p")


def test_configured_provider_disabled_by_default(monkeypatch):
    from app.core.config import get_settings

    monkeypatch.setattr(get_settings(), "recommendation_llm_url", "", raising=False)
    assert configured_provider() is None


def test_configured_provider_from_settings(monkeypatch):
    from app.core.config import get_settings

    settings = get_settings()
    monkeypatch.setattr(settings, "recommendation_llm_url", "http://rxps:11434/v1", raising=False)
    monkeypatch.setattr(settings, "recommendation_llm_model", "qwen3", raising=False)
    provider = configured_provider()
    assert isinstance(provider, OpenAICompatProvider)
    assert provider.model == "qwen3"
    assert provider.url == "http://rxps:11434/v1"


async def test_refresh_narrative_task_noop_when_llm_disabled(api, monkeypatch):
    from app.modules.recommendations import tasks as rec_tasks

    monkeypatch.setattr(rec_tasks, "configured_provider", lambda: None)
    # Returns quietly before touching the database: narratives are optional.
    await rec_tasks.refresh_narrative.func(str(uuid.uuid4()))


async def test_refresh_narrative_task_survives_llm_failure(api, admin, monkeypatch, caplog):
    puzzler = await invited_user(api, admin, "recboom", PASSWORD)
    await add_item(
        api,
        puzzler["tokens"],
        puzzle={"brand": "Pomegranate Artesa", "title": "Boom Wish", "piece_count": 500},
        status="wishlist",
    )

    class ExplodingProvider:
        model = "boom-model"

        async def generate(self, system: str, prompt: str) -> str:
            raise NarrativeError("llm down")

    from app.modules.recommendations import tasks as rec_tasks

    monkeypatch.setattr(rec_tasks, "configured_provider", lambda: ExplodingProvider())
    with caplog.at_level(logging.ERROR, logger="app.modules.recommendations.tasks"):
        await rec_tasks.refresh_narrative.func(puzzler["user"]["id"])
    assert any("Narrative refresh failed" in record.message for record in caplog.records)
