"""Lookup sidecar: barcode resolution with a local corpus and optional upstreams.

Resolution order for one barcode:
1. corpus hit -> answer (no upstream call, free, instant)
2. recent miss (inside the TTL) -> 404 without asking upstream again
3. upstreams in order -> first hit is inserted into the corpus (the cache
   grows with every external answer) and returned
4. no answer anywhere -> record the miss, 404

The response schema mirrors PieceKeeper's ProviderMatch so the HTTP lookup
provider in the main app is a dumb pass-through.
"""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import httpx
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from sqlalchemy import func, select

from app.config import get_settings
from app.db import get_sessions, init_db
from app.importer import import_tsv
from app.models import Corpus, Miss
from app.normalize import normalize_barcode
from app.providers import configured_upstreams

logger = logging.getLogger(__name__)


class MatchOut(BaseModel):
    brand: str
    title: str
    piece_count: int
    artist: str | None = None
    dimensions: str | None = None
    image_url: str | None = None
    confidence: float = 0.7
    source: str


class StatsOut(BaseModel):
    corpus: int
    misses: int
    by_source: dict[str, int]


class UpstreamOut(BaseModel):
    name: str
    configured: bool


class StatusOut(BaseModel):
    """Deployment self-description for PieceKeeper's admin integrations card:
    which upstreams are in the chain and what the corpus holds. One call, so
    the main app's status check needs no quota and no sidecar round trips."""

    upstreams: list[UpstreamOut]
    corpus: int
    misses: int
    by_source: dict[str, int]


def _utcnow() -> datetime:
    """Naive UTC, matching the timestamps the SQLite round trip hands back."""
    return datetime.now(UTC).replace(tzinfo=None)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    await init_db()
    settings = get_settings()
    if settings.bootstrap_import:
        async with get_sessions()() as session:
            count = (await session.execute(select(func.count()).select_from(Corpus))).scalar_one()
            if count == 0:
                await import_tsv(session, settings.bootstrap_import)
    yield


app = FastAPI(title="PieceKeeper lookup", lifespan=lifespan)


async def resolve(barcode: str) -> MatchOut | None:
    """The pipeline above; None means a genuine miss."""
    normalized = normalize_barcode(barcode)
    if not normalized:
        return None
    settings = get_settings()
    upstreams = configured_upstreams()

    async with get_sessions()() as session:
        corpus = await session.get(Corpus, normalized)
        if corpus is not None:
            return MatchOut(
                brand=corpus.brand,
                title=corpus.title,
                piece_count=corpus.piece_count,
                artist=corpus.artist,
                dimensions=corpus.dimensions,
                image_url=corpus.image_url,
                source=corpus.source,
            )

        miss = await session.get(Miss, normalized)
        if (
            miss is not None
            and miss.at is not None
            and miss.at > _utcnow() - timedelta(days=settings.miss_ttl_days)
        ):
            return None  # asked recently and nobody knew: keep the quota

        async with httpx.AsyncClient(timeout=settings.upstream_timeout_seconds) as client:
            answered = False  # any upstream that actually responded
            for upstream in upstreams:
                try:
                    match = await upstream.lookup(normalized, client)
                except Exception:  # noqa: BLE001 - a flaky upstream is a miss
                    logger.warning("Upstream %s failed for %s", upstream.name, normalized)
                    continue
                answered = True
                if match is None:
                    continue
                session.add(
                    Corpus(
                        barcode=normalized,
                        brand=match.brand,
                        title=match.title,
                        piece_count=match.piece_count,
                        image_url=match.image_url,
                        source=match.source,
                    )
                )
                await session.commit()
                return MatchOut(
                    brand=match.brand,
                    title=match.title,
                    piece_count=match.piece_count,
                    image_url=match.image_url,
                    source=match.source,
                )

        if not answered:
            # Every upstream failed (rate limit, network): retryable on the
            # next scan — recording a miss would shelve the barcode for the
            # whole TTL.
            return None

        # The upstreams answered and nobody knew. merge covers both a first
        # miss and a TTL refresh (onupdate stamps the new ask time).
        await session.merge(Miss(barcode=normalized))
        await session.commit()
        return None


@app.get("/health")
async def health() -> dict[str, str | int]:
    async with get_sessions()() as session:
        corpus = (await session.execute(select(func.count()).select_from(Corpus))).scalar_one()
    return {"status": "ok", "corpus": corpus}


@app.get("/api/barcode/{barcode}", response_model=MatchOut)
async def lookup(barcode: str) -> MatchOut:
    match = await resolve(barcode)
    if match is None:
        raise HTTPException(status_code=404, detail="not found")
    return match


@app.get("/api/stats", response_model=StatsOut)
async def stats() -> StatsOut:
    async with get_sessions()() as session:
        corpus = (await session.execute(select(func.count()).select_from(Corpus))).scalar_one()
        misses = (await session.execute(select(func.count()).select_from(Miss))).scalar_one()
        rows = await session.execute(select(Corpus.source, func.count()).group_by(Corpus.source))
        by_source = {source: count for source, count in rows}
    return StatsOut(corpus=corpus, misses=misses, by_source=by_source)


@app.get("/api/status", response_model=StatusOut)
async def sidecar_status() -> StatusOut:
    """The upstream chain as this deployment runs it, in priority order:
    MySpeedPuzzling only when a PAT is configured, UPCitemdb always in
    (its free tier is keyless), EAN-DB only when a JWT is configured."""
    from app.providers import EanDb, MySpeedPuzzling, Upcitemdb

    async with get_sessions()() as session:
        corpus = (await session.execute(select(func.count()).select_from(Corpus))).scalar_one()
        misses = (await session.execute(select(func.count()).select_from(Miss))).scalar_one()
        rows = await session.execute(select(Corpus.source, func.count()).group_by(Corpus.source))
        by_source = {source: count for source, count in rows}
    return StatusOut(
        upstreams=[
            UpstreamOut(name=MySpeedPuzzling.name, configured=bool(get_settings().msp_token)),
            UpstreamOut(name=Upcitemdb.name, configured=True),
            UpstreamOut(name=EanDb.name, configured=bool(get_settings().eandb_key)),
        ],
        corpus=corpus,
        misses=misses,
        by_source=by_source,
    )
