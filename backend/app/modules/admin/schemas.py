import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field


class AdminUserOut(BaseModel):
    """What the accounts list shows: identity plus the admin flag."""

    id: uuid.UUID
    email: str
    display_name: str | None = None
    is_superuser: bool
    is_active: bool
    created_at: datetime


class AdminUserPage(BaseModel):
    """The accounts list envelope: one page plus the total under the
    current filter, so the admin pages through a large membership instead
    of fetching every account at once."""

    items: list[AdminUserOut]
    total: int


class AdminUserUpdate(BaseModel):
    """v1.1 accounts: every field optional — only what is sent changes.
    The superuser flag keeps its guards (self-modification, last superuser);
    deactivation shares them: nobody deactivates themselves or the last
    admin, and a deactivated account's sessions die with it."""

    is_superuser: bool | None = None
    is_active: bool | None = None
    display_name: str | None = Field(default=None, max_length=80)


class AdminPasswordResetIn(BaseModel):
    """Admin-set password. Length matches the registration rule
    (MIN_PASSWORD_LENGTH in the auth manager); hashing goes through the
    same user manager, and the reset revokes the account's sessions."""

    password: str = Field(min_length=8, max_length=128)


class AdminUserMembership(BaseModel):
    """One workspace the account belongs to, with its role."""

    workspace_id: uuid.UUID
    workspace_name: str
    role: str
    is_personal: bool


class AdminUserDetail(AdminUserOut):
    """The accounts drill-down: identity plus memberships and aggregate
    activity — counts only, no items or completions of other members."""

    memberships: list[AdminUserMembership]
    items: int
    completions: int


# ---- Shares admin (v1.1): every public link, with a kill switch -------------


class AdminShareOut(BaseModel):
    """One share link as the admin sees it: what it exposes, whose it is,
    and whether it is still live. Owner email is None for links whose
    creator account was deleted (created_by is SET NULL)."""

    id: uuid.UUID
    kind: str
    workspace_id: uuid.UUID
    workspace_name: str
    owner_email: str | None
    created_at: datetime
    revoked_at: datetime | None


# ---- Overview (v1.1): instance-wide aggregates, counts only ---------------


class OverviewTopPuzzle(BaseModel):
    """One row of the "most completed / most owned" lists: the catalog
    entry plus its count. No member identities — the privacy line is
    counts, never who."""

    puzzle_id: uuid.UUID
    brand: str
    title: str
    piece_count: int
    count: int


class AdminOverviewOut(BaseModel):
    """The read-only dashboard behind the admin Overview card: how the
    instance is doing, not who is doing what."""

    puzzles: int
    puzzles_verified: int
    puzzles_unverified: int
    open_flags: int
    accounts: int
    accounts_active: int
    workspaces: int
    items: int
    completions: int
    completions_last_30_days: int
    active_shares: int
    top_completed: list[OverviewTopPuzzle]
    top_owned: list[OverviewTopPuzzle]


# ---- Integration diagnostics (v0.12): is every lookup piece configured and alive?


class LookupProviderStatus(BaseModel):
    """One LOOKUP_PROVIDERS entry: did its adapter instantiate?"""

    name: str
    configured: bool
    error: str | None = None


class SidecarUpstreamStatus(BaseModel):
    """An upstream inside the sidecar's chain, as the sidecar reports it."""

    name: str
    configured: bool


class SidecarStatus(BaseModel):
    """The lookup sidecar (compose profile "lookup"): reachable, and what
    its corpus holds. Reachable is None when the sidecar is not wired up."""

    configured: bool
    reachable: bool | None = None
    corpus: int | None = None
    misses: int | None = None
    by_source: dict[str, int] | None = None
    upstreams: list[SidecarUpstreamStatus] | None = None
    latency_ms: int | None = None
    error: str | None = None


class WorkerStatus(BaseModel):
    """The background worker, read from the procrastinate queue tables."""

    alive: bool
    last_heartbeat_age_seconds: float | None = None
    todo: int | None = None
    doing: int | None = None
    failed: int | None = None
    oldest_todo_age_seconds: float | None = None
    error: str | None = None


class EnrichmentStatus(BaseModel):
    """Provider answers cached so far — proof the whole chain ran."""

    cached_lookups: int
    found: int
    by_provider: dict[str, int]
    last_completed_at: datetime | None = None


class IntegrationsStatus(BaseModel):
    """The passive snapshot behind the admin Integrations card."""

    providers: list[LookupProviderStatus]
    sidecar: SidecarStatus
    worker: WorkerStatus
    enrichment: EnrichmentStatus


class IntegrationsProbeIn(BaseModel):
    """Live-check request: the barcode providers are asked about. Any valid
    EAN works — the probe validates the pipeline, not puzzle knowledge."""

    barcode: str = "4005556244952"


class ProbeResult(BaseModel):
    """One provider's live-check outcome.

    ok = answered (a match, or a healthy sidecar); no_match = the pipeline
    worked but nobody knows this barcode; error = the check itself failed;
    skipped = the provider is listed but not correctly configured.
    """

    name: str
    status: Literal["ok", "no_match", "error", "skipped"]
    latency_ms: int
    detail: str | None = None


class IntegrationsProbe(BaseModel):
    barcode: str
    results: list[ProbeResult]
