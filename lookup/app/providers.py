"""Upstream barcode providers. None of them are required.

The corpus is the primary source; upstreams fill the gaps. A provider
returns None for "unknown barcode" and raises only for conditions a retry
could fix (network, 5xx) — the same contract PieceKeeper's adapters use.
"""

from dataclasses import dataclass

import httpx

from app.normalize import clean_title, extract_piece_count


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


def configured_upstreams() -> list[Upcitemdb | EanDb]:
    """The upstream chain, in priority order.

    UPCitemdb leads (keyless free tier answers first and costs nothing);
    EAN-DB joins when a JWT is configured — its structured answers
    (manufacturer, category, image) tend to be better puzzle data, so it
    fills the gaps the free tier misses. A per-upstream failure (rate
    limit, quota, network) never stops the chain.
    """
    from app.config import get_settings

    upstreams: list[Upcitemdb | EanDb] = [Upcitemdb()]
    if get_settings().eandb_key:
        upstreams.append(EanDb())
    return upstreams
