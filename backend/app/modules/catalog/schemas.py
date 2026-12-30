import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class PuzzleCreate(BaseModel):
    """Manual catalog entry fields (inline on the add-item form)."""

    barcode: str | None = Field(default=None, max_length=64)
    brand: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=300)
    piece_count: int = Field(gt=0)
    artist: str | None = Field(default=None, max_length=200)
    dimensions: str | None = Field(default=None, max_length=100)
    image_url: str | None = Field(default=None, max_length=1000)
    # Pack member fields (v0.23): set only when this row is one puzzle of a
    # multi-puzzle box. Both must be given together — a member always knows
    # its position and the box size.
    pack_index: int | None = Field(default=None, ge=1)
    pack_size: int | None = Field(default=None, ge=2)
    pack_label: str | None = Field(default=None, max_length=200)

    @model_validator(mode="after")
    def pack_fields_come_together(self) -> "PuzzleCreate":
        if (self.pack_index is None) != (self.pack_size is None):
            raise ValueError("pack_index and pack_size are both required for a pack member")
        if self.pack_index is not None and self.pack_size is not None:
            if self.pack_index > self.pack_size:
                raise ValueError("pack_index must be within the pack (1..pack_size)")
        return self


class PuzzleOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    barcode: str | None
    brand: str
    title: str
    piece_count: int
    # Pack member fields (v0.23): NULL on single-puzzle boxes. Defaults keep
    # them optional in the OpenAPI contract (older clients send none).
    pack_index: int | None = Field(default=None, ge=1)
    pack_size: int | None = Field(default=None, ge=2)
    pack_label: str | None = Field(default=None, max_length=200)
    artist: str | None
    dimensions: str | None
    image_url: str | None
    source: str
    verified: bool
    # Phase 4 verification state: who confirmed a community entry and when.
    verified_at: datetime | None
    verified_by_user_id: uuid.UUID | None
    # Contributor provenance (plan §14): which workspace added this entry.
    # The scan UI uses it to know whether the user may confirm it.
    workspace_id: uuid.UUID | None


class PuzzleSearchOut(BaseModel):
    """Paginated catalog browse/search envelope (v0.11.0): the page plus the
    total under the current filter, so the admin list can page through tens
    of thousands of entries without fetching them all."""

    items: list[PuzzleOut]
    total: int


class PuzzleStatsOut(BaseModel):
    """App-wide aggregate facts about one catalog entry — counts only.

    Every authenticated member can read these (the catalog is shared
    infrastructure), but member identities and times stay private: the
    per-workspace usage list remains superuser-only.
    """

    collections: int
    items: int
    completions: int
    solvers: int


class PuzzleCollectionOut(BaseModel):
    """Which collections (workspaces) hold items for one catalog entry —
    superuser catalog management (v0.11.0)."""

    workspace_id: uuid.UUID
    workspace_name: str
    is_personal: bool
    item_count: int


class LookupOut(BaseModel):
    """Scan result (plan §6): a match, or not_found with a fast manual path.

    not_found is a normal outcome (barcode coverage is poor, plan §13) and
    never blocks adding a puzzle; the client pre-fills the manual form with
    the scanned barcode either way.
    """

    status: Literal["found", "not_found"]
    puzzle: PuzzleOut | None = None
    source: Literal["catalog", "community", "provider"] | None = None
    confidence: float = Field(ge=0.0, le=1.0)


class PuzzleCorrectIn(BaseModel):
    """Correction fields for an unverified catalog entry (plan §12).

    Barcode is deliberately absent: identity is a merge concern, not an edit.
    """

    brand: str | None = Field(default=None, min_length=1, max_length=200)
    title: str | None = Field(default=None, min_length=1, max_length=300)
    piece_count: int | None = Field(default=None, gt=0)
    artist: str | None = Field(default=None, max_length=200)
    dimensions: str | None = Field(default=None, max_length=100)
    image_url: str | None = Field(default=None, max_length=1000)


class FlagCreate(BaseModel):
    reason: str = Field(min_length=1, max_length=1000)

    @field_validator("reason")
    @classmethod
    def reason_is_not_blank(cls, value: str) -> str:
        value = value.strip()
        if not value:
            raise ValueError("reason must not be blank")
        return value


class FlagOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    puzzle_id: uuid.UUID
    reason: str
    created_at: datetime


class FlagListOut(BaseModel):
    """A moderation flag plus the entry it points at (superuser triage view)."""

    flag: FlagOut
    puzzle: PuzzleOut


class DuplicateGroupOut(BaseModel):
    """Merge candidates sharing (brand, title, piece_count) case-insensitively."""

    brand: str
    title: str
    piece_count: int
    puzzles: list[PuzzleOut]


class MergeIn(BaseModel):
    into: uuid.UUID
