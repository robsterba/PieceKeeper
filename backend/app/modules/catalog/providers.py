"""Pluggable barcode lookup providers (build plan §6, §14).

A provider is a small adapter class behind a name; ``LOOKUP_PROVIDERS`` lists
names in priority order. Two ship today:

* ``http`` — the adapter for the optional lookup sidecar (``lookup/`` in this
  repo, compose profile "lookup") that answers from an offline barcode corpus
  plus optional upstreams. Enabling it is config only:
  ``LOOKUP_PROVIDERS=["http"]`` and ``LOOKUP_HTTP_URL`` pointing at the
  sidecar's barcode endpoint.
* ``serper`` — a search-engine fallback (v0.11.2): one Google search for the
  barcode via serper.dev, then the top product pages are fetched and parsed
  with the add-by-URL pipeline (same SSRF guard, same store-page parser).
  It reaches puzzles no barcode database has — retailer pages and the
  puzzle-EAN pages that search engines index. Needs ``LOOKUP_SERPER_KEY``.

Provider lookup coverage is expected to be poor for puzzles (§13): the
pipeline treats every provider result as an unverified hint, and a miss is a
normal outcome that must never block manual entry.
"""

from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass

import httpx


@dataclass(frozen=True)
class ProviderMatch:
    """What a provider could tell us about one barcode."""

    brand: str
    title: str
    piece_count: int
    artist: str | None = None
    dimensions: str | None = None
    image_url: str | None = None
    confidence: float = 1.0


class LookupProvider(ABC):
    """Adapter contract: try one barcode, return a match or None.

    Implementations must never raise for "unknown barcode"; raise only for
    conditions a retry could fix (the worker treats a raise as a miss for
    that provider and moves on).
    """

    name: str = "provider"

    @abstractmethod
    async def lookup(self, barcode: str) -> ProviderMatch | None: ...


# Registry of known provider names -> factories (the class objects double as
# factories; the real adapters also accept a ``transport`` kwarg for tests).
# Adapters register themselves at import time (tests register fakes here).
_registry: dict[str, Callable[..., LookupProvider]] = {}


def register_provider(cls: type[LookupProvider]) -> type[LookupProvider]:
    _registry[cls.name] = cls
    return cls


@register_provider
class HttpLookupProvider(LookupProvider):
    """Lookup sidecar adapter (v0.10): GET ``{LOOKUP_HTTP_URL}/{barcode}``.

    The sidecar answers from its offline corpus and optional upstreams; its
    response mirrors ProviderMatch. A 404 is a miss, transport errors and 5xx
    raise (the worker treats a raise as a miss for this scan, retryable on
    the next one — the barcode_lookups cache only stores definitive answers).
    """

    name = "http"

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        from app.core.config import get_settings

        settings = get_settings()
        if not settings.lookup_http_url:
            raise RuntimeError(
                'The "http" lookup provider needs LOOKUP_HTTP_URL '
                "(the sidecar's barcode endpoint base, e.g. http://lookup:8000/api/barcode)"
            )
        self._base = settings.lookup_http_url.rstrip("/")
        self._timeout = settings.lookup_http_timeout_seconds
        self._transport = transport  # tests inject httpx.MockTransport

    async def lookup(self, barcode: str) -> ProviderMatch | None:
        async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as client:
            response = await client.get(f"{self._base}/{barcode}")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        body = response.json()
        return ProviderMatch(
            brand=str(body.get("brand") or ""),
            title=str(body.get("title") or ""),
            piece_count=int(body.get("piece_count") or 0),
            artist=body.get("artist"),
            dimensions=body.get("dimensions"),
            image_url=body.get("image_url"),
            confidence=float(body.get("confidence") or 0.7),
        )


def configured_providers() -> list[LookupProvider]:
    """Instantiate the providers named in settings, in configured priority order.

    Unknown names are a deployment error: fail fast at call time with a clear
    message rather than silently skipping a configured provider.
    """
    from app.core.config import get_settings

    providers: list[LookupProvider] = []
    for name in get_settings().lookup_providers:
        if name not in _registry:
            raise RuntimeError(
                f"Unknown lookup provider {name!r} in LOOKUP_PROVIDERS "
                f"(known: {sorted(_registry) or 'none'})"
            )
        providers.append(_registry[name]())
    return providers


def instantiate_provider(
    name: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> LookupProvider:
    """Build one provider by name, or raise with the reason it cannot be built.

    The admin integrations card uses this to report per-provider status
    (KeyError = unknown name, RuntimeError = missing config) and the live
    probe uses it to exercise one provider at a time. ``transport`` is the
    test seam the real adapters accept; production passes None.
    """
    if name not in _registry:
        raise KeyError(name)
    if transport is None:
        return _registry[name]()
    return _registry[name](transport=transport)


@register_provider
class SerperLookupProvider(LookupProvider):
    """Search-engine fallback (v0.11.2): serper.dev Google search for the
    barcode, then parse the top product pages with the add-by-URL pipeline.

    One search per barcode is the entire quota cost; the page fetches are
    plain outbound requests through the same SSRF-guarded fetch the URL
    ingest uses. A candidate page wins only when the parser reads a real
    product from it — brand, title, and a plausible piece count — so junk
    results stay misses. Transport errors raise (retryable next scan);
    "no page parsed" is a plain None.
    """

    name = "serper"
    search_url = "https://google.serper.dev/search"
    candidates = 3

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        from app.core.config import get_settings

        settings = get_settings()
        if not settings.lookup_serper_key:
            raise RuntimeError(
                'The "serper" lookup provider needs LOOKUP_SERPER_KEY '
                "(a serper.dev API key — free signup includes ~2,500 credits)"
            )
        self._key = settings.lookup_serper_key
        self._timeout = settings.lookup_serper_timeout_seconds
        self._transport = transport  # tests inject httpx.MockTransport

    async def lookup(self, barcode: str) -> ProviderMatch | None:
        from app.modules.url_ingest import service as url_ingest_service

        async with httpx.AsyncClient(timeout=self._timeout, transport=self._transport) as client:
            response = await client.post(
                self.search_url,
                headers={"X-API-KEY": self._key, "Content-Type": "application/json"},
                json={"q": f'"{barcode}" puzzle', "num": 10},
            )
        response.raise_for_status()
        links = [
            str(item.get("link"))
            for item in (response.json().get("organic") or [])
            if item.get("link")
        ]

        for link in links[: self.candidates]:
            try:
                page = await url_ingest_service.fetch_page(link)
            except url_ingest_service.UnsafeUrlError:
                continue  # a search result pointing at private space: skip it
            if page.status != "ok":
                continue
            hint = url_ingest_service.extract_hint(page.html, page.final_url)
            if hint.brand and hint.title and hint.piece_count is not None and hint.piece_count >= 2:
                return ProviderMatch(
                    brand=hint.brand,
                    title=hint.title,
                    piece_count=hint.piece_count,
                    artist=hint.artist,
                    dimensions=hint.dimensions,
                    image_url=hint.image_url,
                    confidence=0.6,  # a parsed store page is a hint, not truth
                )
        return None
