"""Upstream barcode providers. None of them are required.

The corpus is the primary source; upstreams fill the gaps. A provider
returns None for "unknown barcode" and raises only for conditions a retry
could fix (network, 5xx) — the same contract PieceKeeper's adapters use.
"""

import logging
import re
from dataclasses import dataclass

import httpx

from app.normalize import clean_title, extract_piece_count

logger = logging.getLogger(__name__)

# MySpeedPuzzling's ean parameter accepts exactly this shape (leading zeros
# tolerated); anything else would 422, so it is not asked at all.
_EAN_RE = re.compile(r"\d{8,14}")

# Derived public-image hosts per API base, resolved once per process (see
# MySpeedPuzzling._public_image_url); the empty string caches "not derivable".
_image_bases: dict[str, str] = {}


@dataclass(frozen=True)
class UpstreamMatch:
    brand: str
    title: str
    piece_count: int  # 0 when nobody said
    image_url: str | None
    source: str


class Upcitemdb:
    """/prod/tr trial endpoint (EXPLORER tier: no signup, ~100 lookups/day).

    The free tier is keyless — rate limits apply per IP. A paid DEV/PRO key
    (optional) upgrades the quota; it is sent as the user_key header.
    """

    name = "upcitemdb"
    base_url = "https://api.upcitemdb.com/prod/tr"

    async def lookup(self, barcode: str, client: httpx.AsyncClient) -> UpstreamMatch | None:
        from app.config import get_settings

        headers = {"accept": "application/json"}
        key = get_settings().upcitemdb_key
        if key:
            headers["user_key"] = key
        response = await client.get(f"{self.base_url}/{barcode}", headers=headers)
        if response.status_code == 404:
            return None
        if response.status_code == 429:
            raise RuntimeError("upcitemdb rate limit")  # retry later
        response.raise_for_status()
        body = response.json()
        if body.get("code") != "OK":
            return None
        items = body.get("items") or []
        if not items:
            return None
        item = items[0]
        title = clean_title(str(item.get("title") or ""))
        brand = clean_title(str(item.get("brand") or ""))
        if not title:
            return None
        piece_count = extract_piece_count(title, str(item.get("category") or "")) or 0
        images = item.get("images") or []
        image_url = str(images[0]) if images else None
        return UpstreamMatch(
            brand=brand,
            title=title,
            piece_count=piece_count,
            image_url=image_url,
            source=self.name,
        )


class EanDb:
    """ean-db.com /api/v2/product: JWT bearer, 250 free lookups per account.

    Structured fields (manufacturer, categories, images) make its answers
    better puzzle data than most retail databases. 404 is a genuine miss;
    quota/auth trouble (402/403) raises so the chain treats it as a failed
    upstream — retryable next scan — instead of shelving the barcode as a
    miss for the whole TTL. An answer is billed once, then it lives in the
    corpus forever.
    """

    name = "eandb"
    base_url = "https://ean-db.com/api/v2/product"

    async def lookup(self, barcode: str, client: httpx.AsyncClient) -> UpstreamMatch | None:
        from app.config import get_settings

        response = await client.get(
            f"{self.base_url}/{barcode}",
            headers={
                "accept": "application/json",
                "Authorization": f"Bearer {get_settings().eandb_key}",
            },
        )
        if response.status_code == 404:
            return None
        response.raise_for_status()  # 402/403/5xx: retryable upstream failure
        product = response.json().get("product") or {}
        titles = product.get("titles") or {}
        title = clean_title(str(titles.get("en") or next(iter(titles.values()), "") or ""))
        if not title:
            return None
        manufacturer = product.get("manufacturer") or {}
        brand = clean_title(str((manufacturer.get("titles") or {}).get("en") or ""))
        categories = product.get("categories") or []
        category = ""
        if categories:
            category = str((categories[0].get("titles") or {}).get("en") or "")
        piece_count = extract_piece_count(title, category) or 0
        images = product.get("images") or []
        image_url = str(images[0].get("url")) if images and images[0].get("url") else None
        return UpstreamMatch(
            brand=brand,
            title=title,
            piece_count=piece_count,
            image_url=image_url,
            source=self.name,
        )


class MySpeedPuzzling:
    """myspeedpuzzling.com /api/v1/puzzles?ean= — the speed puzzlers' catalog.

    A personal access token (profile settings → API tokens, after accepting
    their fair-use policy) unlocks the documented exact-barcode lookup: the
    card carries the puzzle's name, manufacturer, exact piece count, every
    EAN it is printed with and a box image — better puzzle data than the
    retail databases, so it leads the chain when configured. Their limit is
    60 requests/min per token (429 + Retry-After); an empty result is a
    genuine miss, auth trouble raises so the chain retries instead of
    shelving the barcode. Point LOOKUP_MSP_BASE_URL at the sandbox to test.
    """

    name = "myspeedpuzzling"

    def __init__(self) -> None:
        from app.config import get_settings

        settings = get_settings()
        self._token = settings.msp_token
        self._base = settings.msp_base_url.rstrip("/")
        self._image_base = settings.msp_image_base.rstrip("/")

    def _headers(self) -> dict[str, str]:
        return {"accept": "application/json", "Authorization": f"Token {self._token}"}

    async def lookup(self, barcode: str, client: httpx.AsyncClient) -> UpstreamMatch | None:
        if not _EAN_RE.fullmatch(barcode):
            return None  # the API's ean parameter is ^\d{8,14}$ — not askable
        response = await client.get(
            f"{self._base}/api/v1/puzzles",
            params={"ean": barcode},
            headers=self._headers(),
        )
        if response.status_code == 404:
            return None
        if response.status_code == 429:
            retry = response.headers.get("Retry-After")
            raise RuntimeError(  # retry later — no miss is recorded
                f"myspeedpuzzling rate limit (retry after {retry}s)"
                if retry
                else "myspeedpuzzling rate limit"
            )
        if response.status_code in (401, 403):
            raise RuntimeError(
                f"myspeedpuzzling rejected the token (HTTP {response.status_code}) "
                "— check LOOKUP_MSP_TOKEN"
            )
        response.raise_for_status()
        puzzles = response.json().get("puzzles") or []
        if not puzzles:
            return None
        # A barcode can sit on several editions; an approved card is the
        # curated one. Everything else on the card (statistics, insights)
        # is irrelevant to a scan.
        card = next((p for p in puzzles if p.get("is_approved")), puzzles[0])
        title = clean_title(str(card.get("name") or ""))
        if not title:
            return None
        manufacturer = card.get("manufacturer") or {}
        brand = clean_title(str(manufacturer.get("name") or ""))
        image_url = None
        if card.get("image"):
            image_url = await self._public_image_url(str(card["image"]), client)
        return UpstreamMatch(
            brand=brand,
            title=title,
            piece_count=int(card.get("pieces_count") or 0),
            image_url=image_url,
            source=self.name,
        )

    async def _public_image_url(self, path: str, client: httpx.AsyncClient) -> str | None:
        """Card images are storage paths (puzzles/…/box.jpg); the public host
        serves /original/{path}. It is the same host /api/v1/brands' absolute
        logo_url is built from, so it is derived once per process and cached
        (LOOKUP_MSP_IMAGE_BASE pins it and skips the derivation)."""
        if self._image_base:
            return f"{self._image_base}/original/{path.lstrip('/')}"
        cached = _image_bases.get(self._base)
        if cached is None:
            cached = (await self._discover_image_base(client)) or ""
            _image_bases[self._base] = cached
        return f"{cached}/original/{path.lstrip('/')}" if cached else None

    async def _discover_image_base(self, client: httpx.AsyncClient) -> str | None:
        try:
            response = await client.get(
                f"{self._base}/api/v1/brands",
                params={"query": "rav"},  # a brand that certainly has a logo
                headers=self._headers(),
            )
            response.raise_for_status()
            brands = response.json().get("brands") or []
            logo = next((str(b.get("logo_url")) for b in brands if b.get("logo_url")), None)
            if logo and "/original/" in logo:
                return logo.rsplit("/original/", 1)[0]
        except Exception:  # noqa: BLE001 - an image is optional, never fatal
            logger.warning(
                "myspeedpuzzling: could not derive the public image host "
                "(set LOOKUP_MSP_IMAGE_BASE to pin it); lookups will omit images"
            )
        return None


def configured_upstreams() -> list[Upcitemdb | EanDb | MySpeedPuzzling]:
    """The upstream chain, in priority order.

    MySpeedPuzzling leads when a PAT is configured — its curated puzzle
    data (exact piece counts, every EAN, box image) beats the retail
    databases, its misses are cheap, and leading preserves UPCitemdb's
    small free quota. UPCitemdb is always in (keyless free tier); EAN-DB
    joins when a JWT is configured. A per-upstream failure (rate limit,
    quota, network) never stops the chain.
    """
    from app.config import get_settings

    upstreams: list[Upcitemdb | EanDb | MySpeedPuzzling] = []
    if get_settings().msp_token:
        upstreams.append(MySpeedPuzzling())
    upstreams.append(Upcitemdb())
    if get_settings().eandb_key:
        upstreams.append(EanDb())
    return upstreams
