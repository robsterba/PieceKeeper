import uuid
from datetime import date
from typing import Literal

from pydantic import BaseModel

SpeedMode = Literal["speed", "competition"]


class BucketOut(BaseModel):
    label: str
    completions: int
    total_active_seconds: int
    total_pieces: int
    pieces_per_minute: float


class StatsSummaryOut(BaseModel):
    completions: int
    total_active_seconds: int
    total_pieces: int
    pieces_per_minute: float
    # v0.16: average of the member's 1-5 enjoyment ratings (None = nothing
    # rated yet).
    avg_rating: float | None = None
    by_bucket: list[BucketOut]


class SpeedRecordOut(BaseModel):
    """Personal best pieces/min for one piece-count bucket (plan §7).

    Raw active time is included alongside the normalized rate: competitive
    speed puzzling compares raw time on a fixed piece count (§7), while the
    rate makes different sizes comparable.
    """

    label: str
    completion_id: uuid.UUID
    title: str
    piece_count: int
    active_seconds: int
    pieces_per_minute: float
    finished_at: date
    group_size: int
    mode: SpeedMode


class SpeedPointOut(BaseModel):
    """One speed completion as a scatter point (pieces/min vs piece count)."""

    completion_id: uuid.UUID
    title: str
    piece_count: int
    pieces_per_minute: float
    finished_at: date
    mode: SpeedMode


class SpeedHistoryOut(BaseModel):
    """One recent speed completion, with its first photo's signed thumb."""

    completion_id: uuid.UUID
    title: str
    piece_count: int
    active_seconds: int
    pieces_per_minute: float
    finished_at: date
    group_size: int
    mode: SpeedMode
    notes: str | None
    thumb_url: str | None


class SpeedStatsOut(BaseModel):
    records: list[SpeedRecordOut]
    points: list[SpeedPointOut]
    history: list[SpeedHistoryOut]
