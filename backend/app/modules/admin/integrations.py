"""Admin integration diagnostics (v0.12): is every lookup piece configured
and alive?

Two read-only views behind the superuser area:

* ``integrations_status`` — the passive snapshot the Integrations card loads.
  It answers from settings (provider chain), the sidecar's ``/api/status``
  (one free HTTP call), the procrastinate queue tables (worker heartbeat and
  backlog), and the barcode_lookups cache (evidence the chain ever ran).
* ``probe_integrations`` — the active "Run live check": exercise each
  configured provider once. The serper check is the only one with a quota
  cost (one search credit); the sidecar check is the same free status ping.
  Probes never write: they call providers directly, not the enrichment path
  that caches answers into the catalog.
"""

import time
from datetime import UTC, datetime
from urllib.parse import urlparse

import httpx
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.modules.admin.schemas import (
    EnrichmentStatus,
    IntegrationsProbe,
    IntegrationsStatus,
    LookupProviderStatus,
    ProbeResult,
    SidecarStatus,
    SidecarUpstreamStatus,
    WorkerStatus,
)
from app.modules.catalog.models import BarcodeLookup

# Workers heartbeat every 10s and prune each other's stale rows at 30s; a
# beat older than this means no live worker is registered.
WORKER_HEARTBEAT_FRESH_SECONDS = 60.0

# Probe details end up in a compact card row; errors (httpx includes the
# whole request line) get clipped instead of stretching the layout.
_DETAIL_MAX = 300


def _clip(message: str) -> str:
    return message if len(message) <= _DETAIL_MAX else f"{message[: _DETAIL_MAX - 1]}…"


async def provider_statuses() -> list[LookupProviderStatus]:
    """One row per LOOKUP_PROVIDERS entry: did its adapter instantiate?"""
    from app.modules.catalog.providers import instantiate_provider

    statuses: list[LookupProviderStatus] = []
    for name in get_settings().lookup_providers:
        try:
            instantiate_provider(name)
        except KeyError:
            statuses.append(
                LookupProviderStatus(
                    name=name,
                    configured=False,
                    error=f"Unknown provider {name!r} in LOOKUP_PROVIDERS",
                )
            )
        except RuntimeError as exc:
            statuses.append(LookupProviderStatus(name=name, configured=False, error=str(exc)))
        else:
            statuses.append(LookupProviderStatus(name=name, configured=True))
    return statuses


def _sidecar_root(url: str) -> str:
    parsed = urlparse(url)
    return f"{parsed.scheme}://{parsed.netloc}"


async def sidecar_status(transport: httpx.AsyncBaseTransport | None = None) -> SidecarStatus:
    """Ping the sidecar's /api/status once: reachable, corpus size, and the
    upstream chain as the sidecar itself runs it."""
    settings = get_settings()
    if "http" not in settings.lookup_providers or not settings.lookup_http_url:
        return SidecarStatus(
            configured=False,
            error='The "http" provider is not in LOOKUP_PROVIDERS (or LOOKUP_HTTP_URL is empty)',
        )
    base = _sidecar_root(settings.lookup_http_url)
    ping_url = f"{base}/api/status"
    started = time.perf_counter()
    try:
        async with httpx.AsyncClient(
            timeout=settings.lookup_http_timeout_seconds, transport=transport
        ) as client:
            response = await client.get(ping_url)
        response.raise_for_status()
        body = response.json()
    except Exception as exc:  # noqa: BLE001 - a status card must never raise
        # Name the address that was tried: a connect failure says nothing on
        # its own ("All connection attempts failed"), and the URL is the fix —
        # e.g. a LOOKUP_HTTP_URL with the host-published port (8010) instead
        # of the in-network one (8000). httpx status errors already embed the
        # URL, so it is not appended twice.
        detail = str(exc) or type(exc).__name__
        if ping_url not in detail:
            detail = f"{detail} — pinged {ping_url}"
        return SidecarStatus(configured=True, reachable=False, error=_clip(detail))
    latency_ms = int((time.perf_counter() - started) * 1000)
    upstreams = [
        SidecarUpstreamStatus(
            name=str(upstream.get("name")), configured=bool(upstream.get("configured"))
        )
        for upstream in (body.get("upstreams") or [])
    ]
    return SidecarStatus(
        configured=True,
        reachable=True,
        corpus=int(body.get("corpus") or 0),
        misses=int(body.get("misses") or 0),
        by_source={
            str(source): int(count) for source, count in (body.get("by_source") or {}).items()
        },
        upstreams=upstreams,
        latency_ms=latency_ms,
    )


async def worker_status(session: AsyncSession) -> WorkerStatus:
    """The queue's own bookkeeping: a fresh worker heartbeat means a live
    worker; todo/failed counts and the oldest waiting job describe backlog."""
    try:
        heartbeat: datetime | None = (
            await session.execute(text("SELECT max(last_heartbeat) FROM procrastinate_workers"))
        ).scalar()
        counts = {
            str(row[0]): int(row[1])
            for row in (
                await session.execute(
                    text("SELECT status, count(*) FROM procrastinate_jobs GROUP BY status")
                )
            ).all()
        }
        # Immediate defers leave scheduled_at NULL; every queue transition
        # writes an event row, so "waiting since" is the latest event of each
        # todo job (retries reset the clock), oldest of those.
        oldest_todo: datetime | None = (
            await session.execute(
                text(
                    "SELECT min(waiting.at) FROM ("
                    "  SELECT max(e.at) AS at FROM procrastinate_events e"
                    "  JOIN procrastinate_jobs j ON j.id = e.job_id"
                    "  WHERE j.status = 'todo' GROUP BY e.job_id"
                    ") waiting"
                )
            )
        ).scalar()
    except Exception as exc:  # noqa: BLE001 - unmigrated DB, permission trouble
        return WorkerStatus(alive=False, error=_clip(str(exc)))

    now = datetime.now(UTC)
    heartbeat_age = (now - heartbeat).total_seconds() if heartbeat is not None else None
    return WorkerStatus(
        alive=heartbeat_age is not None and heartbeat_age < WORKER_HEARTBEAT_FRESH_SECONDS,
        last_heartbeat_age_seconds=heartbeat_age,
        todo=int(counts.get("todo", 0)),
        doing=int(counts.get("doing", 0)),
        failed=int(counts.get("failed", 0)),
        oldest_todo_age_seconds=(now - oldest_todo).total_seconds()
        if oldest_todo is not None
        else None,
    )


async def enrichment_status(session: AsyncSession) -> EnrichmentStatus:
    """What the provider pipeline cached so far — the "it works" evidence."""
    total = (await session.execute(select(func.count()).select_from(BarcodeLookup))).scalar_one()
    found = (
        await session.execute(
            select(func.count()).select_from(BarcodeLookup).where(BarcodeLookup.found.is_(True))
        )
    ).scalar_one()
    last_completed: datetime | None = (
        await session.execute(select(func.max(BarcodeLookup.completed_at)))
    ).scalar()
    rows = (
        await session.execute(
            select(BarcodeLookup.provider, func.count()).group_by(BarcodeLookup.provider)
        )
    ).all()
    return EnrichmentStatus(
        cached_lookups=total,
        found=found,
        by_provider={provider: count for provider, count in rows},
        last_completed_at=last_completed,
    )


async def integrations_status(
    session: AsyncSession, transport: httpx.AsyncBaseTransport | None = None
) -> IntegrationsStatus:
    """The passive snapshot; every piece is read-only and never raises."""
    return IntegrationsStatus(
        providers=await provider_statuses(),
        sidecar=await sidecar_status(transport=transport),
        worker=await worker_status(session),
        enrichment=await enrichment_status(session),
    )


async def probe_integrations(
    barcode: str, transport: httpx.AsyncBaseTransport | None = None
) -> IntegrationsProbe:
    """Exercise each configured provider once and report what happened.

    The sidecar check is the free status ping; every other provider answers a
    real lookup for ``barcode`` (serper spends one search credit). A mis-
    configured provider is reported as skipped with its reason, not run.
    """
    from app.modules.catalog.providers import instantiate_provider

    results: list[ProbeResult] = []
    for provider in await provider_statuses():
        if not provider.configured:
            results.append(
                ProbeResult(
                    name=provider.name, status="skipped", latency_ms=0, detail=provider.error
                )
            )
            continue
        started = time.perf_counter()
        try:
            if provider.name == "http":
                # The free check: the same status ping the card does on load.
                sidecar = await sidecar_status(transport=transport)
                detail = (
                    f"reachable — corpus holds {sidecar.corpus} rows"
                    if sidecar.reachable
                    else (sidecar.error or "unreachable")
                )
                results.append(
                    ProbeResult(
                        name=provider.name,
                        status="ok" if sidecar.reachable else "error",
                        latency_ms=int((time.perf_counter() - started) * 1000),
                        detail=_clip(detail),
                    )
                )
                continue
            match = await instantiate_provider(provider.name, transport=transport).lookup(barcode)
            if match is None:
                detail = f"no answer for {barcode} — the pipeline works, nobody lists this barcode"
            else:
                detail = f"match: {match.brand} — {match.title} ({match.piece_count} pieces)"
            results.append(
                ProbeResult(
                    name=provider.name,
                    status="no_match" if match is None else "ok",
                    latency_ms=int((time.perf_counter() - started) * 1000),
                    detail=detail,
                )
            )
        except Exception as exc:  # noqa: BLE001 - the probe reports, never raises
            results.append(
                ProbeResult(
                    name=provider.name,
                    status="error",
                    latency_ms=int((time.perf_counter() - started) * 1000),
                    detail=_clip(str(exc) or type(exc).__name__),
                )
            )
    return IntegrationsProbe(barcode=barcode, results=results)
