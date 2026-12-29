"""Lookup sidecar configuration: 12-factor, everything from the environment."""

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """The sidecar is deliberately tiny: one SQLite file, optional upstreams."""

    # SQLite file inside the mounted volume. 5.7M rows is comfortably small
    # for SQLite; the write pattern (imports + cache inserts) is single-writer.
    db_path: str = "/data/lookup.db"
    # UPCitemdb: always in the upstream chain — it runs keyless on the free
    # EXPLORER tier (~100 lookups/day). A key only upgrades the quota to a
    # paid DEV/PRO plan.
    upcitemdb_key: str = ""
    # ean-db.com product API: JWT bearer, 250 free lookups per account.
    # Unlike UPCitemdb there is no keyless tier — empty key = not in the chain.
    eandb_key: str = ""
    # myspeedpuzzling.com puzzle catalog: a personal access token (profile
    # settings, after accepting their fair-use policy) unlocks the documented
    # GET /api/v1/puzzles?ean= lookup (60 requests/min per token). Curated
    # puzzle data with exact piece counts, so it leads the chain when set;
    # empty token = not in the chain.
    msp_token: str = ""
    # API base — point at https://sandbox.myspeedpuzzling.com to test there.
    msp_base_url: str = "https://myspeedpuzzling.com"
    # Card images arrive as storage paths; the public host is derived once
    # from /api/v1/brands' absolute logo_url. Set this to pin the host
    # explicitly (e.g. https://images.example.com) and skip that derivation.
    msp_image_base: str = ""
    # Shared timeout for every upstream in the chain.
    upstream_timeout_seconds: float = 5.0
    # Negative-cache TTL: a barcode the upstreams could not answer is not
    # asked again for this many days (the free quota is precious).
    miss_ttl_days: int = 30
    # Optional boot-time import (e.g. the shipped sample corpus for e2e).
    # Runs once when the corpus table is empty, then serves.
    bootstrap_import: str = ""

    model_config = SettingsConfigDict(
        env_prefix="LOOKUP_",
        env_file=(".env",),
        extra="ignore",
    )


@lru_cache
def get_settings() -> Settings:
    return Settings()
