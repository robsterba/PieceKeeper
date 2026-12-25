import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class WorkspaceOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    is_personal: bool
    created_at: datetime
    role: str
    member_count: int
    # Own membership flag (v0.8.0): is this member's times/stats shared with
    # the workspace's other members?
    share_stats: bool = False
    # Model-level shared flag (v0.8.0): true for households, false for
    # personal shelves — including someone else's personal workspace the
    # viewer was invited into. ``is_personal`` is viewer-relative and cannot
    # tell those two apart; UIs that mean "a household" must check this.
    is_shared: bool = False


class WorkspaceCreate(BaseModel):
    """Create a shared (household) workspace; the creator becomes its owner."""

    name: str = Field(min_length=1, max_length=200)


class MemberOut(BaseModel):
    """One household member. Emails are visible to fellow members (a
    household knows its own people); display_name falls back to the email
    local-part until the user sets one."""

    user_id: uuid.UUID
    display_name: str
    email: str
    role: str
    share_stats: bool
    # Member check color (v0.20): this member's palette key for the household
    # card swatches and the covers-view checks. None renders the default green.
    color: str | None = None


class MembershipMeUpdate(BaseModel):
    """Self-service update of own membership (share-stats toggle)."""

    share_stats: bool


class InviteCreate(BaseModel):
    workspace_id: uuid.UUID
    role: str = "member"
    expires_in_days: int = Field(default=14, ge=1, le=90)


class InviteOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    workspace_id: uuid.UUID
    role: str
    created_at: datetime
    expires_at: datetime | None
    used_at: datetime | None


class InviteCreated(InviteOut):
    """Create response includes the raw token exactly once; only its hash is stored."""

    token: str
