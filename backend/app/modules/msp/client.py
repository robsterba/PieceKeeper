"""HTTP access to MySpeedPuzzling's documented API v1.

Only the pieces the import needs: who the token belongs to (GET /me), the
player's own results (GET /me/results, one call per discipline — the
response is complete, no pagination), and the public image host (derived
from GET /brands' absolute logo_url, the same host puzzle images are
served from). ``transport`` is the test seam (httpx.MockTransport); every
call is authenticated with the user's PAT via the Token scheme.
"""

from __future__ import annotations

import logging
from datetime import date
from typing import Any

import httpx

logger = logging.getLogger(__name__)

# Card images arrive as storage paths; the public host is resolved once per
# process from /brands' absolute logo_url (see fetch_image_base). The empty
# string caches "not derivable" so a failing derivation never repeats.
_IMAGE_BASES: dict[str, str] = {}


class MspUnavailable(Exception):
    """Network/5xx trouble reaching MySpeedPuzzling — retryable later."""


class MspTokenRejected(Exception):
    """The token was refused (401/403) — the user must fix it."""


def _base() -> str:
    from app.core.config import get_settings

    return get_settings().msp_base_url.rstrip("/")


def _timeout() -> float:
    from app.core.config import get_settings

    return get_settings().msp_timeout_seconds


def _headers(token: str) -> dict[str, str]:
    return {"accept": "application/json", "Authorization": f"Token {token}"}


async def _get(
    path: str,
    token: str,
    transport: httpx.AsyncBaseTransport | None,
    params: dict[str, str] | None = None,
) -> dict[str, Any]:
    try:
        async with httpx.AsyncClient(timeout=_timeout(), transport=transport) as client:
            response = await client.get(f"{_base()}{path}", params=params, headers=_headers(token))
    except httpx.HTTPError as exc:
        raise MspUnavailable(f"could not reach MySpeedPuzzling ({exc})") from exc
    if response.status_code in (401, 403):
        raise MspTokenRejected(f"MySpeedPuzzling rejected the token (HTTP {response.status_code})")
    if response.status_code >= 500:
        raise MspUnavailable(f"MySpeedPuzzling returned HTTP {response.status_code}")
    if response.status_code != 200:
        raise MspUnavailable(f"unexpected MySpeedPuzzling response (HTTP {response.status_code})")
    return response.json()


async def fetch_me(token: str, transport: httpx.AsyncBaseTransport | None = None) -> dict[str, Any]:
    """GET /api/v1/me — validates the token and names the account."""
    return await _get("/api/v1/me", token, transport)


async def fetch_results(
    token: str,
    result_type: str,
    transport: httpx.AsyncBaseTransport | None = None,
) -> list[dict[str, Any]]:
    """GET /api/v1/me/results?type=… — one discipline's complete result list."""
    body = await _get("/api/v1/me/results", token, transport, params={"type": result_type})
    results = body.get("results") or []
    return [row for row in results if isinstance(row, dict)]


async def fetch_image_base(
    token: str, transport: httpx.AsyncBaseTransport | None = None
) -> str | None:
    """The public host serving ``/original/{path}`` images.

    Derived once per API base from GET /brands' absolute logo_url — the same
    UploaderHelper base the puzzle card images use — and cached for the
    process. A failure caches "" so import runs keep working without images.
    """
    cached = _IMAGE_BASES.get(_base())
    if cached is not None:
        return cached or None
    base = ""
    try:
        brands = (await _get("/api/v1/brands", token, transport, params={"query": "rav"})).get(
            "brands"
        ) or []
        logo = next((str(b.get("logo_url")) for b in brands if b.get("logo_url")), None)
        if logo and "/original/" in logo:
            base = logo.rsplit("/original/", 1)[0]
    except Exception as exc:  # noqa: BLE001 - an image is optional, never fatal
        logger.warning("MySpeedPuzzling image host could not be derived (%s)", exc)
    _IMAGE_BASES[_base()] = base
    return base or None


def public_image_url(image_base: str | None, path: str | None) -> str | None:
    """An absolute, https URL for a result's puzzle image path, if any."""
    if not path:
        return None
    if path.startswith(("http://", "https://")):
        return path
    if not image_base:
        return None
    return f"{image_base}/original/{path.lstrip('/')}"


def finish_date(raw: str | None) -> date | None:
    """The result's calendar day in the puzzler's own offset (never
    converted to the server's time zone — a solve at 23:40 stays that day)."""
    if not raw:
        return None
    try:
        from datetime import datetime

        return datetime.fromisoformat(raw.replace("Z", "+00:00")).date()
    except ValueError:
        return None
