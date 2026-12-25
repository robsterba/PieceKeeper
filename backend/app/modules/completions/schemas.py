import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

CompletionMode = Literal["casual", "speed", "competition"]


class CompletionCreate(BaseModel):
    item_id: uuid.UUID
    finished_at: date
    active_seconds: int = Field(
        default=0,
        ge=0,
        description="Pause-aware solve time in seconds; omit or send 0 for an untimed completion",
    )
    mode: CompletionMode = "casual"
    group_size: int = Field(default=1, ge=1, le=100)
    notes: str | None = None
    # v0.16: optional enjoyment rating captured at completion time. Stored as
    # the member's personal rating for the puzzle (latest opinion wins), not
    # as a property of this completion row.
    rating: int | None = Field(default=None, ge=1, le=5)


class CompletionOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    item_id: uuid.UUID
    user_id: uuid.UUID
    # Household (v0.8.0): whose completion this is — display name with the
    # email local-part fallback. Lets shared-workspace lists label members.
    user_display_name: str = ""
    finished_at: date
    active_seconds: int
    mode: str
    group_size: int
    notes: str | None
    created_at: datetime
    piece_count: int
    pieces_per_minute: float


class MemberCompletionOut(BaseModel):
    """One member's derived completion state on an item (v0.8.0): dates only.

    The always-visible household view that answers "have one or both of us
    finished this?" — never includes times; times ride the share_stats opt-in.
    """

    user_id: uuid.UUID
    display_name: str
    last_finished_at: date
    completions_count: int
    # Member check color (v0.20): this member's palette key, so the covers
    # grid can draw their completed check in their color. None renders the
    # default green.
    color: str | None = None


class PhotoOut(BaseModel):
    """Photo metadata plus signed media URLs (plan §8: signed-URL serving)."""

    id: uuid.UUID
    completion_id: uuid.UUID
    width: int
    height: int
    created_at: datetime
    url: str
    web_url: str
    thumb_url: str
