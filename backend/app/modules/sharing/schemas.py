import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.modules.catalog.schemas import PuzzleOut
from app.modules.stats.schemas import StatsSummaryOut

ShareKind = Literal["collection", "stats"]


class ShareCreate(BaseModel):
    workspace_id: uuid.UUID
    kind: ShareKind


class ShareOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    token: str
    kind: ShareKind
    workspace_id: uuid.UUID
    workspace_name: str
    created_at: datetime
    revoked_at: datetime | None


class SharedItemOut(BaseModel):
    """One collection entry as seen through a public share link.

    Deliberately excludes personal fields (notes, borrower, storage location,
    missing pieces, ratings): a shared collection shows what was puzzled,
    not the household's private bookkeeping.
    """

    id: uuid.UUID
    status: str
    tags: list[str] = []
    completions_count: int
    created_at: datetime
    puzzle: PuzzleOut


class SharedCollectionOut(BaseModel):
    items: list[SharedItemOut]
    total: int


class SharedStatsOut(BaseModel):
    summary: StatsSummaryOut


class SharedPayloadOut(BaseModel):
    """Public share payload: kind decides which section is populated."""

    kind: ShareKind
    workspace_name: str
    collection: SharedCollectionOut | None = None
    stats: SharedStatsOut | None = None
