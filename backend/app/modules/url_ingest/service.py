"""URL ingest service: fetch a store page the user pasted and extract a hint.

Pipeline (build brief, add-by-url): SSRF-guarded fetch -> JSON-LD ``Product``
-> OpenGraph -> heuristic extraction -> EAN composition with the existing
barcode pipeline (catalog -> community -> async providers). The result is a
hint for the add form, never an automatic add.

The fetch is the real security surface: the API runs inside the homelab, so
the guard validates DNS results before dialing, dials a pinned IP (anti
rebinding), and re-runs on every redirect hop. The parser is pure functions
over the HTML string, unit-tested against checked-in fixture pages.
"""

import asyncio
import ipaddress
import json
import re
import socket
import time
import urllib.parse
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass
from html import unescape
from typing import Any, Literal
from urllib.parse import urljoin

import httpx
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.modules.catalog import service as catalog_service
from app.modules.catalog.schemas import PuzzleOut
from app.modules.url_ingest.schemas import UrlLookupOut

# ---- Budgets: the user is actively waiting for a prefill -------------------

TOTAL_BUDGET_SECONDS = 8.0
CONNECT_TIMEOUT_SECONDS = 4.0
MAX_REDIRECTS = 3
MAX_HTML_BYTES = 2 * 1024 * 1024
MAX_IMAGE_URL_LENGTH = 1000  # PuzzleCreate.image_url cap; longer store CDNs are dropped

# The api role runs one uvicorn process (docker-entrypoint.sh), so in-process
# caching and rate limiting are per-deployment accurate.
CACHE_TTL_SECONDS = 24 * 60 * 60
CACHE_MAX_ENTRIES = 512
RATE_LIMIT_CALLS = 10
RATE_LIMIT_WINDOW_SECONDS = 60.0

# Store bot-walls (AWS WAF and friends) fingerprint the whole header set,
# not just the user agent: a plain tool UA with minimal headers draws a
# JavaScript challenge the fetcher cannot execute, and a page the member
# can read in their browser comes back "unreadable". Sending the header
# set of a current browser reads the same page the member would see
# opening the link — one user-initiated fetch, for the prefill they
# asked for. Puzzle Warehouse started challenging the old headers in
# December 2026; this restored it without touching the guard.
USER_AGENT = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)

# The Sec-Fetch-* trio a browser sends, so WAF fingerprints read the
# fetch as what it is: a document navigation, or an image load.
_DOCUMENT_FETCH_HEADERS = {
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Sec-Fetch-User": "?1",
    "Upgrade-Insecure-Requests": "1",
}
_IMAGE_FETCH_HEADERS = {
    "Sec-Fetch-Dest": "image",
    "Sec-Fetch-Mode": "no-cors",
    "Sec-Fetch-Site": "cross-site",
}


class UnsafeUrlError(ValueError):
    """The URL (or a redirect target) points where we must not fetch (SSRF)."""


class RateLimitedError(Exception):
    """The user exceeded the lookup rate limit (maps to 429)."""


@dataclass(frozen=True)
class ProductHint:
    """What the parser could read from one store page."""

    title: str | None = None
    brand: str | None = None
    piece_count: int | None = None
    artist: str | None = None
    dimensions: str | None = None
    image_url: str | None = None
    barcode: str | None = None


@dataclass(frozen=True)
class FetchResult:
    status: Literal["ok", "timeout", "blocked", "not_html"]
    html: str = ""
    final_url: str = ""


# ---- SSRF guard: validate before dialing, pin the dial, re-guard redirects --

# Shared/CGNAT space (RFC 6598): stdlib is_private does not cover it, and it
# is exactly where container/metadata services like to live.
_BLOCKED_NETWORKS = (ipaddress.ip_network("100.64.0.0/10"),)


def _ip_is_allowed(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if (
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    ):
        return False
    return not any(ip in network for network in _BLOCKED_NETWORKS)


@dataclass(frozen=True)
class Target:
    """A shape-validated URL hop: guaranteed scheme/host, no userinfo."""

    scheme: str
    host: str
    port: int | None
    netloc: str
    path: str
    query: str


def _validated_target(raw_url: str) -> Target:
    """Parse and shape-check one URL (initial or redirect hop)."""
    parts = urllib.parse.urlsplit(raw_url)
    if parts.scheme not in ("http", "https"):
        raise UnsafeUrlError("Only http(s) links are supported")
    host = (parts.hostname or "").lower()
    if not host:
        raise UnsafeUrlError("That link has no host")
    # Embedded credentials ("http://user:pass@host/") smuggle past simple
    # host checks; nobody needs them to share a puzzle link.
    if parts.username is not None or parts.password is not None:
        raise UnsafeUrlError("Links with embedded credentials are not supported")
    try:
        port = parts.port  # property access validates the port
    except ValueError:
        raise UnsafeUrlError("That link has an invalid port") from None
    return Target(parts.scheme, host, port, parts.netloc, parts.path, parts.query)


async def _resolve_public_ip(host: str, port: int) -> str:
    """Resolve the host and require a public address; returns the pinned IP.

    Anti-rebinding: the request dials this literal IP, never the hostname
    again. TLS SNI and certificate verification still use the real hostname
    via the ``sni_hostname`` extension (probed against httpx 0.28).
    """
    if get_settings().url_lookup_allow_private_targets:
        # e2e/CI fixture stacks only (see Settings): dial the host as-is.
        return host
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror:
        raise UnsafeUrlError("That link's host could not be resolved") from None
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            continue
        if _ip_is_allowed(ip):
            return str(ip)
    raise UnsafeUrlError("That link points at a private address; refusing to fetch")


def _looks_like_html(text: str) -> bool:
    head = text.lstrip()[:512].lower()
    return any(marker in head for marker in ("<!doctype html", "<html", "<head", "<body", "<meta"))


def _pinned_request(
    client: httpx.AsyncClient,
    target: Target,
    ip: str,
    remaining: float,
    *,
    accept: str = "text/html,application/xhtml+xml",
    is_image: bool = False,
) -> httpx.Request:
    """GET the URL while dialing the validated IP: URL host rewritten to the
    IP (httpx dials URL hosts literally), Host header + SNI kept as the real
    netloc/hostname, per-hop timeout clipped to the remaining budget. The
    header set mirrors a browser navigation (or image load) so store
    bot-walls serve the real page instead of a JS challenge."""
    netloc = f"[{ip}]" if ":" in ip else ip
    if target.port is not None:
        netloc = f"{netloc}:{target.port}"
    pinned_url = urllib.parse.urlunsplit((target.scheme, netloc, target.path, target.query, ""))
    return client.build_request(
        "GET",
        pinned_url,
        headers={
            "Host": target.netloc,
            "User-Agent": USER_AGENT,
            "Accept": accept,
            "Accept-Language": "en-US,en;q=0.9",
            **(_IMAGE_FETCH_HEADERS if is_image else _DOCUMENT_FETCH_HEADERS),
        },
        # build_request converts this to the mapping httpcore expects;
        # a raw Timeout in extensions would crash the pool.
        timeout=httpx.Timeout(
            min(remaining, CONNECT_TIMEOUT_SECONDS),
            connect=CONNECT_TIMEOUT_SECONDS,
        ),
        extensions={"sni_hostname": target.host},
    )


async def fetch_page(
    raw_url: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> FetchResult:
    """Guarded fetch of one page, following at most MAX_REDIRECTS hops, each
    hop re-validated and re-resolved. Unsafe redirect targets raise
    UnsafeUrlError (the whole link is unsafe, not a soft miss). The transport
    seam exists for tests; production calls never pass it."""
    parts = _validated_target(raw_url)
    deadline = time.monotonic() + TOTAL_BUDGET_SECONDS
    current = raw_url
    hops = 0
    async with httpx.AsyncClient(
        follow_redirects=False, trust_env=False, transport=transport
    ) as client:
        while True:
            port = parts.port or (443 if parts.scheme == "https" else 80)
            ip = await _resolve_public_ip(parts.host, port)
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return FetchResult("timeout")
            request = _pinned_request(client, parts, ip, remaining)
            try:
                response = await client.send(request, stream=True)
            except httpx.TimeoutException:
                return FetchResult("timeout")
            except httpx.HTTPError:
                return FetchResult("blocked")

            if response.status_code in (301, 302, 303, 307, 308) and response.headers.get(
                "location"
            ):
                await response.aclose()
                if hops >= MAX_REDIRECTS:
                    return FetchResult("blocked")
                current = urljoin(current, response.headers["location"])
                parts = _validated_target(current)  # redirect hops re-run the guard
                hops += 1
                continue

            # Read the body with a hard cap, then look at what we got.
            body = bytearray()
            try:
                async for chunk in response.aiter_bytes():
                    body.extend(chunk)
                    if len(body) >= MAX_HTML_BYTES:
                        break
            except httpx.TimeoutException:
                return FetchResult("timeout")
            except httpx.HTTPError:
                return FetchResult("blocked")
            finally:
                await response.aclose()

            if response.status_code >= 400:
                # Bot-walls answer 403/429; dead products 404. Nothing to read.
                return FetchResult("blocked")
            html = bytes(body).decode("utf-8", errors="replace")
            content_type = response.headers.get("content-type", "")
            if "html" in content_type or _looks_like_html(html):
                return FetchResult("ok", html=html, final_url=current)
            return FetchResult("not_html")


# ---- Binary fetch (v0.10.2 image mirroring) ---------------------------------

_IMAGE_ACCEPT = "image/avif,image/webp,image/png,image/jpeg,*/*;q=0.8"


async def _fetch_image_from(
    client: httpx.AsyncClient,
    start: str,
    deadline: float,
    max_bytes: int,
) -> tuple[bytes, str] | None:
    """One image fetch from `start`, redirects included: same guard
    pipeline as fetch_page (per-hop validation, IP pinning, budget).
    Connect-level failures propagate so the caller can decide on a
    plain-http retry. Returns the bytes + content type, or None when
    nothing usable came back (blocked, 404, timeout, oversize, non-image)."""
    parts = _validated_target(start)
    current = start
    hops = 0
    while True:
        port = parts.port or (443 if parts.scheme == "https" else 80)
        ip = await _resolve_public_ip(parts.host, port)
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return None
        request = _pinned_request(client, parts, ip, remaining, accept=_IMAGE_ACCEPT, is_image=True)
        try:
            response = await client.send(request, stream=True)
        except httpx.TimeoutException:
            return None
        except httpx.ConnectError:
            raise
        except httpx.HTTPError:
            return None

        if response.status_code in (301, 302, 303, 307, 308) and response.headers.get("location"):
            await response.aclose()
            if hops >= MAX_REDIRECTS:
                return None
            current = urljoin(current, response.headers["location"])
            parts = _validated_target(current)  # redirect hops re-run the guard
            hops += 1
            continue

        body = bytearray()
        try:
            async for chunk in response.aiter_bytes():
                body.extend(chunk)
                if len(body) > max_bytes:
                    break
        except httpx.TimeoutException:
            return None
        except httpx.HTTPError:
            return None
        finally:
            await response.aclose()

        if response.status_code >= 400:
            return None
        content_type = response.headers.get("content-type", "").split(";")[0].strip().lower()
        # Explicit non-image answers (bot-wall HTML, JSON) are misses; a
        # missing or generic type passes — the PIL decode downstream is the
        # real gate on what gets stored. Store CDNs also send a bare
        # "image" with no subtype (Puzzle Warehouse's CDN started doing
        # exactly that, silently failing every mirror for its entries) —
        # that passes too.
        if content_type and not (
            content_type.startswith("image") or content_type == "application/octet-stream"
        ):
            return None
        if len(body) > max_bytes:
            return None
        return bytes(body), content_type or "application/octet-stream"


async def fetch_image(
    raw_url: str, *, transport: httpx.AsyncBaseTransport | None = None
) -> tuple[bytes, str] | None:
    """Guarded fetch of one remote image for local mirroring (v0.10.2): the
    bytes and content type, or None when nothing usable came back. An https
    target that refuses the connection gets a single plain-http retry —
    some image CDNs are http-only, and the catalog upgrades stored schemes
    to https (mixed-content rule), so this rescues links that upgrade
    killed. The transport seam exists for tests; production never passes it."""
    parts = _validated_target(raw_url)
    schemes = ["https", "http"] if parts.scheme == "https" else ["http"]
    deadline = time.monotonic() + TOTAL_BUDGET_SECONDS
    max_bytes = get_settings().media_max_upload_bytes
    async with httpx.AsyncClient(
        follow_redirects=False, trust_env=False, transport=transport
    ) as client:
        for scheme in schemes:
            start = (
                raw_url
                if scheme == parts.scheme
                else urllib.parse.urlunsplit((scheme, parts.netloc, parts.path, parts.query, ""))
            )
            try:
                return await _fetch_image_from(client, start, deadline, max_bytes)
            except httpx.ConnectError:
                continue
    return None


# ---- Parser: pure functions over the HTML string ----------------------------

_JSON_LD_RE = re.compile(
    r"<script[^>]*type=[\"']application/ld\+json[\"'][^>]*>(.*?)</script>",
    re.IGNORECASE | re.DOTALL,
)
_META_TAG_RE = re.compile(r"<meta\s[^>]*>", re.IGNORECASE)
_META_PROP_RE = re.compile(r"(?:property|name)=[\"']([^\"']+)[\"']", re.IGNORECASE)
_META_CONTENT_RE = re.compile(r"content=[\"']([^\"']*)[\"']", re.IGNORECASE)

# Number + a pieces word, in the languages the target stores actually use
# ("1000 pieces", "1000-piece", "1.000 Teile", "35 pcs"). Thousands separators
# only match as 3-digit groups, so prices ("19.99") cannot sneak through.
_PIECES_RE = re.compile(
    r"(\d{1,5}(?:[.,]\d{3})+|\d{1,5})\s*[-–]?\s*(?:pcs?|pieces?|pc\b|teile?|teili\b|pi[eè]ces?|piezas?)\b",
    re.IGNORECASE,
)
_MULTIPACK_BEFORE_RE = re.compile(r"\d\s*[x×]\s*$", re.IGNORECASE)
_ARTIST_RE = re.compile(
    r"(?i:art(?:work)?\s+by|artist)\s*:?\s+((?-i:[A-ZÀ-Þ][\w'’\-]*(?:\s+(?-i:[A-ZÀ-Þ][\w'’\-]*)){0,3}))"
)
_DIMENSIONS_RE = re.compile(
    r"(\d+(?:[.,]\d+)?)\s*[x×]\s*(\d+(?:[.,]\d+)?)\s*(cm|inch|inches|in\b|zoll|″|\")",
    re.IGNORECASE,
)
# Real jigsaw puzzles run 2 to ~52,000 pieces; anything else is a misread.
_MIN_PIECES, _MAX_PIECES = 2, 60_000


def _meta_props(html: str) -> dict[str, str]:
    props: dict[str, str] = {}
    for tag in _META_TAG_RE.findall(html):
        prop = _META_PROP_RE.search(tag)
        content = _META_CONTENT_RE.search(tag)
        if prop and content and prop.group(1).lower() not in props:
            props[prop.group(1).lower()] = unescape(content.group(1))
    return props


def _walk_products(node: Any) -> list[dict[str, Any]]:
    """All JSON-LD Product/ProductGroup nodes, including nested @graphs."""
    found: list[dict[str, Any]] = []
    if isinstance(node, dict):
        types = node.get("@type")
        type_names = types if isinstance(types, list) else [types]
        if any(isinstance(t, str) and t in ("Product", "ProductGroup") for t in type_names):
            found.append(node)
        for value in node.values():
            found.extend(_walk_products(value))
    elif isinstance(node, list):
        for item in node:
            found.extend(_walk_products(item))
    return found


def _first_image_url(value: Any) -> str | None:
    """JSON-LD image is a string, a list, or an object with a url."""
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return _first_image_url(value.get("url") or value.get("contentUrl"))
    if isinstance(value, list):
        for item in value:
            url = _first_image_url(item)
            if url:
                return url
    return None


def _normalize_gtin(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    digits = re.sub(r"\D", "", value)
    return digits if len(digits) in (8, 12, 13, 14) else None


def _piece_candidates(text: str) -> list[int]:
    """Piece counts mentioned near a pieces word, traps filtered."""
    candidates: list[int] = []
    for match in _PIECES_RE.finditer(text):
        # "2 x 500 pieces" multipacks: the number before is per-box count.
        before = text[max(0, match.start() - 12) : match.start()]
        if _MULTIPACK_BEFORE_RE.search(before):
            continue
        count = int(match.group(1).replace(",", "").replace(".", ""))
        if _MIN_PIECES <= count <= _MAX_PIECES:
            candidates.append(count)
    return candidates


def _pick_piece_count(*texts: str | None) -> int | None:
    """Smallest count from the first source that mentions any (titles are
    cleaner than marketing descriptions, and the minimum side-steps sales
    copy like "as much fun as our 5000-piece flagship")."""
    for text in texts:
        if not text:
            continue
        candidates = _piece_candidates(text)
        if candidates:
            return min(candidates)
    return None


def _clean_title(raw: str, brand: str | None, piece_count: int | None) -> str:
    """Strip store suffixes (``| Shop``), piece-count fragments, trailing
    "jigsaw puzzle" filler, and a leading brand; falls back to the original
    when cleaning would empty it."""
    text = unescape(raw).split("|")[0]
    if piece_count is not None:
        text = re.sub(
            rf"\s*[-–—,]?\s*{piece_count}\s*[-–]?\s*(?:pcs?|pieces?|pc|teile?|teili)\b.*$",
            "",
            text,
            flags=re.IGNORECASE,
        )
    text = re.sub(r"\s*[-–—]\s*(?:jigsaw\s+)?puzzle\s*$", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s+(?:jigsaw\s+)?puzzle$", "", text, flags=re.IGNORECASE)
    if brand:
        text = re.sub(rf"^{re.escape(brand)}\s*[-–:]\s*", "", text, flags=re.IGNORECASE)
    text = " ".join(text.split())
    return text if len(text) >= 2 else " ".join(unescape(raw).split())


def _extract_artist(*texts: str | None) -> str | None:
    for text in texts:
        if not text:
            continue
        match = _ARTIST_RE.search(text)
        if match:
            return " ".join(match.group(1).split()).rstrip(".,;:")
    return None


def _extract_dimensions(*texts: str | None) -> str | None:
    for text in texts:
        if not text:
            continue
        match = _DIMENSIONS_RE.search(text)
        if match:
            width = match.group(1).replace(",", ".")
            height = match.group(2).replace(",", ".")
            unit = match.group(3).lower()
            unit = "cm" if unit == "cm" else "in"
            return f"{width} x {height} {unit}"
    return None


def extract_hint(html: str, base_url: str) -> ProductHint:
    """Parse one store page: JSON-LD Product first, OpenGraph fallback,
    heuristics (piece count, artist, dimensions) over titles and descriptions."""
    products: list[dict[str, Any]] = []
    for block in _JSON_LD_RE.findall(html):
        try:
            products.extend(_walk_products(json.loads(block)))
        except ValueError:
            continue  # malformed JSON-LD is common; the OG fallback still runs
    product = products[0] if products else {}
    meta = _meta_props(html)

    name = product.get("name")
    title_sources: list[str | None] = [name, meta.get("og:title")]
    description = product.get("description")
    desc_sources: list[str | None] = [
        description,
        meta.get("og:description"),
        meta.get("description"),
    ]

    brand = None
    raw_brand = product.get("brand")
    if isinstance(raw_brand, dict):
        raw_brand = raw_brand.get("name")
    if isinstance(raw_brand, list) and raw_brand:
        raw_brand = raw_brand[0]
    brand = raw_brand if isinstance(raw_brand, str) else meta.get("og:site_name")

    piece_count = _pick_piece_count(*title_sources, *desc_sources)
    title = _clean_title(title_sources[0] or title_sources[1] or "", brand, piece_count)

    barcode = None
    for key in ("gtin", "gtin13", "gtin12", "gtin14", "ean"):
        barcode = _normalize_gtin(product.get(key))
        if barcode:
            break

    image_url = _first_image_url(product.get("image")) or meta.get("og:image")
    if image_url:
        image_url = urljoin(base_url, image_url)
        if len(image_url) > MAX_IMAGE_URL_LENGTH:
            image_url = None

    return ProductHint(
        title=title or None,
        brand=" ".join(brand.split()) if brand else None,
        piece_count=piece_count,
        artist=_extract_artist(*desc_sources),
        dimensions=_extract_dimensions(*desc_sources),
        image_url=image_url,
        barcode=barcode,
    )


# ---- Cache and rate limit (single api process: see docker-entrypoint) -------


@dataclass(frozen=True)
class _CacheEntry:
    fetched_at: float
    fetch: FetchResult
    hint: ProductHint | None


_cache: dict[str, _CacheEntry] = {}
_rate_events: dict[uuid.UUID, deque[float]] = defaultdict(deque)


def _cache_get(url: str) -> _CacheEntry | None:
    entry = _cache.get(url)
    if entry is None:
        return None
    if time.monotonic() - entry.fetched_at > CACHE_TTL_SECONDS:
        _cache.pop(url, None)
        return None
    return entry


def _cache_put(url: str, fetch: FetchResult, hint: ProductHint | None) -> None:
    if len(_cache) >= CACHE_MAX_ENTRIES:
        _cache.clear()
    _cache[url] = _CacheEntry(time.monotonic(), fetch, hint)


def check_rate_limit(user_id: uuid.UUID) -> bool:
    """Sliding window per user; cache hits skip this entirely."""
    now = time.monotonic()
    events = _rate_events[user_id]
    while events and now - events[0] > RATE_LIMIT_WINDOW_SECONDS:
        events.popleft()
    if len(events) >= RATE_LIMIT_CALLS:
        return False
    events.append(now)
    if len(_rate_events) > 10_000:  # unbounded growth guard; 10k users >> deployment
        _rate_events.clear()
    return True


# ---- Orchestration ----------------------------------------------------------


def _domain(url: str) -> str:
    return urllib.parse.urlsplit(url).netloc or url


async def lookup_url(session: AsyncSession, user_id: uuid.UUID, raw_url: str) -> UrlLookupOut:
    """One paste, one answer: validate -> fetch (cached) -> parse -> compose
    with the barcode pipeline. Misses are normal and carry a reason."""
    url = raw_url.strip()
    _validated_target(url)  # UnsafeUrlError surfaces even for cached URLs

    entry = _cache_get(url)
    if entry is None:
        if not check_rate_limit(user_id):
            raise RateLimitedError()
        fetch = await fetch_page(url)
        hint = extract_hint(fetch.html, fetch.final_url) if fetch.status == "ok" else None
        entry = _CacheEntry(time.monotonic(), fetch, hint)
        _cache_put(url, fetch, hint)

    fetch, hint = entry.fetch, entry.hint
    if hint is None:
        reason: Literal["timeout", "blocked", "not_html"] | None = (
            fetch.status if fetch.status != "ok" else None
        )
        return UrlLookupOut(url=url, domain=_domain(url), status="not_found", reason=reason)

    # EAN composition: a store-published GTIN runs the same pipeline a scan
    # does. The catalog entry is authoritative; store data fills gaps.
    match = None
    if hint.barcode:
        outcome = await catalog_service.lookup_barcode(session, hint.barcode)
        if outcome.should_enrich:
            from app.core.tasks import defer

            await defer(catalog_service.ENRICH_TASK, barcode=outcome.barcode)
        if outcome.puzzle is not None:
            match = PuzzleOut.model_validate(outcome.puzzle)

    title: str | None
    brand: str | None
    piece_count: int | None
    artist: str | None
    dimensions: str | None
    image_url: str | None
    if match is not None:
        title, brand, piece_count = match.title, match.brand, match.piece_count
        artist = match.artist or hint.artist
        dimensions = match.dimensions or hint.dimensions
        image_url = match.image_url or hint.image_url
    else:
        title, brand, piece_count = hint.title, hint.brand, hint.piece_count
        artist, dimensions, image_url = hint.artist, hint.dimensions, hint.image_url

    found = any((title, brand, piece_count, hint.barcode, match))
    return UrlLookupOut(
        url=fetch.final_url or url,
        domain=_domain(fetch.final_url or url),
        status="found" if found else "not_found",
        title=title,
        brand=brand,
        piece_count=piece_count,
        artist=artist,
        dimensions=dimensions,
        image_url=image_url,
        barcode=hint.barcode,
        catalog_match=match,
    )
