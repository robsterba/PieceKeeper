import uuid
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.modules.catalog.schemas import PuzzleCreate, PuzzleOut
from app.modules.collection.models import ITEM_STATUSES
from app.modules.completions.schemas import MemberCompletionOut


class ItemCreate(BaseModel):
    """Add a puzzle to a workspace: new catalog fields or an existing puzzle id."""

    workspace_id: uuid.UUID | None = None  # default: the user's personal workspace
    puzzle_id: uuid.UUID | None = None
    puzzle: PuzzleCreate | None = None
    status: str = "unopened"
    storage_location: str | None = Field(default=None, max_length=200)
    missing_pieces: int = Field(default=0, ge=0)
    borrower: str | None = Field(default=None, max_length=200)
    lent_out_at: date | None = None
    notes: str | None = None
    tags: list[str] = []

    @model_validator(mode="after")
    def exactly_one_puzzle_source(self) -> "ItemCreate":
        if (self.puzzle_id is None) == (self.puzzle is None):
            raise ValueError("Provide either puzzle fields or puzzle_id, not both")
        if self.status not in ITEM_STATUSES:
            raise ValueError(f"status must be one of {', '.join(ITEM_STATUSES)}")
        if self.status == "lent_out" and not self.borrower:
            raise ValueError("borrower is required when status is lent_out")
        return self


class ItemUpdate(BaseModel):
    status: str | None = None
    storage_location: str | None = Field(default=None, max_length=200)
    missing_pieces: int | None = Field(default=None, ge=0)
    borrower: str | None = Field(default=None, max_length=200)
    lent_out_at: date | None = None
    notes: str | None = None
    tags: list[str] | None = None

    @model_validator(mode="after")
    def validate_status(self) -> "ItemUpdate":
        if self.status is not None and self.status not in ITEM_STATUSES:
            raise ValueError(f"status must be one of {', '.join(ITEM_STATUSES)}")
        return self


class CollectionItemOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    workspace_id: uuid.UUID
    status: str
    storage_location: str | None
    missing_pieces: int
    # Personal enjoyment rating (v0.16): the requesting user's own 1-5 rating
    # for this puzzle. Per-member private — another member's rating never
    # rides along here.
    your_rating: int | None = None
    borrower: str | None
    lent_out_at: date | None
    # The permanent completion record (v0.24): the earliest known date the
    # item was finished. Survives trade-away and every other status move;
    # None = never completed.
    completed_at: date | None = None
    notes: str | None
    created_at: datetime
    updated_at: datetime
    tags: list[str] = []
    puzzle: PuzzleOut
    completions_count: int
    # Household indicator (v0.8.0): which current members have completed this
    # item and when — dates only, never times. Empty for fresh items.
    household: list[MemberCompletionOut] = []


class CollectionListOut(BaseModel):
    items: list[CollectionItemOut]
    total: int


class RatingUpdate(BaseModel):
    """Set or clear the current member's rating for one puzzle.

    rating=None clears it; 1-5 replaces any earlier opinion (latest wins).
    """

    rating: int | None = Field(default=None, ge=1, le=5)


class RatingOut(BaseModel):
    rating: int | None


class SuggestionsOut(BaseModel):
    """Free-text values used before (v0.17) — the datalist source for the
    add/edit forms, so users reuse tags and shelf names instead of forking
    near-duplicates."""

    tags: list[str] = []
    locations: list[str] = []
    borrowers: list[str] = []


class TagOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str


class DuplicateOut(BaseModel):
    """One collection item the add-form guard matched (v0.22): enough to say
    "you already have this" and link to it, no more. Pack fields (v0.23) let
    the form tell a pack match from a plain duplicate."""

    id: uuid.UUID
    status: str
    brand: str
    title: str
    piece_count: int
    pack_index: int | None = None
    pack_size: int | None = None
    pack_label: str | None = None


class DuplicateListOut(BaseModel):
    items: list[DuplicateOut]


class PackBoxIn(BaseModel):
    """Box-level facts shared by every puzzle in a multi-puzzle package
    (v0.23). No piece count: the members carry their own."""

    barcode: str | None = Field(default=None, max_length=64)
    brand: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=300)
    artist: str | None = Field(default=None, max_length=200)
    dimensions: str | None = Field(default=None, max_length=100)
    image_url: str | None = Field(default=None, max_length=1000)


class PackMemberIn(BaseModel):
    """One puzzle inside the box: its own piece count and optional name."""

    piece_count: int = Field(gt=0)
    label: str | None = Field(default=None, max_length=200)


class PackAddIn(BaseModel):
    """Add a whole multi-puzzle package (v0.23): one catalog row per member,
    one collection item per member — every puzzle then lives its own
    lifecycle (status, solves, loans, shelf)."""

    pack: PackBoxIn
    members: list[PackMemberIn] = Field(min_length=2, max_length=50)
    workspace_id: uuid.UUID | None = None  # default: the user's personal workspace
    status: str = "unopened"
    storage_location: str | None = Field(default=None, max_length=200)
    missing_pieces: int = Field(default=0, ge=0)
    borrower: str | None = Field(default=None, max_length=200)
    lent_out_at: date | None = None
    notes: str | None = None
    tags: list[str] = []

    @model_validator(mode="after")
    def validate_add(self) -> "PackAddIn":
        if self.status not in ITEM_STATUSES:
            raise ValueError(f"status must be one of {', '.join(ITEM_STATUSES)}")
        if self.status == "lent_out" and not self.borrower:
            raise ValueError("borrower is required when status is lent_out")
        return self


class PackAddOut(BaseModel):
    items: list[CollectionItemOut]


class ImportRowErrorOut(BaseModel):
    """One rejected CSV row (row numbers are 1-based data rows)."""

    row: int
    reason: str


class ImportReportOut(BaseModel):
    """Batch import result: failures are listed, never fatal."""

    imported: int
    failed: int
    errors: list[ImportRowErrorOut]
