"""A mock MySpeedPuzzling API for e2e/CI (MSP_FIXTURE_ENABLED=true).

Serves fixed, secret-free data under /msp-fixture with the same paths the
real client walks (MSP_BASE_URL=http://api:8000/msp-fixture): /api/v1/me,
/api/v1/me/results, /api/v1/brands. The only accepted token is
``msp_pat_fixture`` — anything else answers 401 so the UI's bad-token path
is exercisable offline. Never registered in production.
"""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Header, HTTPException

router = APIRouter(prefix="/msp-fixture")

FIXTURE_TOKEN = "msp_pat_fixture"

ME = {
    "id": "01920000-0000-7000-8000-000000000001",
    "name": "Fixture Puzzler",
    "email": None,
    "code": "FIXTURE",
    "country": None,
    "isPrivate": False,
    "hasActiveMembership": False,
}

BRANDS = {
    "count": 1,
    "brands": [
        {
            "id": "01920000-0000-7000-8000-000000000002",
            "name": "Ravensburger",
            "slug": "ravensburger",
            "logo_url": "https://images.example.com/original/brands/ravensburger.png",
            "puzzles_count": 900,
        }
    ],
}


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
    relay_total_seconds: int | None = None,
) -> dict:
    """One result row — snake_case JSON, exactly like the real API."""
    return {
        "time_id": time_id,
        "puzzle_id": f"01920000-0000-7000-8000-{time_id[-12:]}",
        "puzzle_name": puzzle_name,
        "manufacturer_name": manufacturer_name,
        "pieces_count": pieces_count,
        "time_seconds": time_seconds,
        "finished_at": finished_at,
        "first_attempt": True,
        "puzzle_image": f"puzzles/fixture/{time_id}.jpg",
        "comment": comment,
        "team_id": team_name,
        "team_name": team_name,
        "date_precision": "day",
        "pieces_placed": pieces_placed,
        "finished_later_seconds": None,
        "relay_total_seconds": relay_total_seconds,
    }


RESULTS: dict[str, list[dict]] = {
    "solo": [
        _result(
            "aaa100000000000000000000000001",
            "Cobblestone Harbor",
            "Ravensburger",
            1000,
            time_seconds=3600,
            finished_at="2026-01-10T15:00:00+00:00",
            comment="First time at the harbor",
        ),
        _result(
            "aaa100000000000000000000000004",
            "Winter Village",
            "Cobble Hill",
            750,
            time_seconds=None,  # a relax solve: untimed
            finished_at="2025-12-24T19:30:00+00:00",
        ),
        _result(
            "aaa100000000000000000000000005",
            "Jumbo Challenge",
            "Jumbo",
            2000,
            time_seconds=None,
            finished_at="2026-02-01T12:00:00+00:00",
            pieces_placed=800,  # the round's time ran out: not importable
        ),
    ],
    "duo": [
        _result(
            "aaa100000000000000000000000002",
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


def _check_token(authorization: str | None) -> None:
    if authorization != f"Token {FIXTURE_TOKEN}":
        raise HTTPException(status_code=401, detail="bad fixture token")


@router.get("/api/v1/me")
async def me(authorization: Annotated[str | None, Header()] = None) -> dict:
    _check_token(authorization)
    await asyncio.sleep(0)  # keep the handler async-shaped like the real ones
    return ME


@router.get("/api/v1/brands")
async def brands(authorization: Annotated[str | None, Header()] = None) -> dict:
    _check_token(authorization)
    return BRANDS


@router.get("/api/v1/me/results")
async def results(
    type: str = "solo", authorization: Annotated[str | None, Header()] = None
) -> dict:
    _check_token(authorization)
    if type not in RESULTS:
        raise HTTPException(status_code=422, detail="unknown type")
    rows = RESULTS[type]
    return {"playerId": ME["id"], "type": type, "count": len(rows), "results": rows}


@router.get("/api/v1/puzzles")
async def puzzles(ean: str = "", authorization: Annotated[str | None, Header()] = None) -> dict:
    """A minimal card answer for the (unused-here) scan path — kept so a
    stray call gets the documented shape instead of a 404."""
    _check_token(authorization)
    return {"count": 0, "total": 0, "page": 1, "limit": 20, "has_more": False, "puzzles": []}
