import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MspImportMode = Literal["casual", "speed", "competition"]
"""Tag applied to imported results that carry a time. MySpeedPuzzling does
not mark which results were competitions, so the caller chooses once per
import; untimed (relax) results always land as casual."""


class MspTokenIn(BaseModel):
    token: str = Field(min_length=8, max_length=80)


class MspStatusOut(BaseModel):
    linked: bool
    token_masked: str | None = None
    account_name: str | None = None
    imported_completions: int = 0
    last_import_at: datetime | None = None


class MspPreviewIn(BaseModel):
    workspace_id: uuid.UUID | None = None


class MspResultRowOut(BaseModel):
    """One MySpeedPuzzling result, as the preview table shows it."""

    model_config = ConfigDict(from_attributes=True)

    time_id: str
    type: Literal["solo", "duo", "team"]
    puzzle_name: str
    manufacturer_name: str
    pieces_count: int
    time_seconds: int | None
    finished_at: date | None
    date_precision: str = "day"
    comment: str | None = None
    team_name: str | None = None
    image_url: str | None = None
    importable: bool
    reason: str | None = None
    already_imported: bool = False
    in_collection: bool = False


class MspPreviewOut(BaseModel):
    account_name: str | None = None
    workspace_id: uuid.UUID
    rows: list[MspResultRowOut]
    total: int
    importable: int
    already_imported: int
    skipped: int


class MspImportIn(BaseModel):
    time_ids: list[str] = Field(min_length=1, max_length=1000)
    mode: MspImportMode = "speed"
    workspace_id: uuid.UUID | None = None


class MspSkippedRow(BaseModel):
    time_id: str
    reason: str


class MspImportReportOut(BaseModel):
    imported: int
    skipped_already_imported: int
    created_puzzles: int
    created_items: int
    skipped: list[MspSkippedRow]
