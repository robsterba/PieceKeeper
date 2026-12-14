from functools import lru_cache
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """App configuration. 12-factor: everything comes from the environment.

    Docker compose and CI provide these via env vars; local dev via backend/.env
    or the repo-root .env used by compose.
    """

    database_url: str = "postgresql+asyncpg://piecekeeper:piecekeeper@localhost:5432/piecekeeper"
    jwt_secret: str = ""
    # "open" (default): anyone can register; an invite token only joins a
    # family/shared catalog. "invite": every sign-up needs a valid token
    # (closed instance).
    registration_mode: Literal["invite", "open"] = "open"
    # 1 hour (v0.15.1): the client refreshes transparently on expiry, and a
    # longer window means far fewer refresh boundaries that a just-redeployed
    # API greets with a burst of 401s.
    access_token_ttl_seconds: int = 3600
    refresh_token_ttl_seconds: int = 2_592_000  # 30 days
    # A token revoked by rotation stays re-rotatable for this long: tabs race
    # one shared refresh token, and the loser of that race replays a token the
    # winner rotated seconds ago (v0.15.1). Replays past the window trip reuse
    # detection as before; logout never gets the grace.
    refresh_rotation_grace_seconds: int = 30
    cors_origins: list[str] = []

    # Object storage (build plan §8): same app code, config only.
    # local = API-served volume (self-host default). "minio" = any
    # S3-compatible server with an explicit endpoint (§11 cloud path):
    # SeaweedFS, Garage, MinIO built from source, R2... — the protocol is
    # identical, only the endpoint differs. "s3" = AWS (endpoint optional).
    # (MinIO deleted its Docker Hub images in Sep 2026; the backend name
    # stuck as the self-host S3-compatible value.)
    storage_backend: Literal["local", "minio", "s3"] = "local"
    storage_local_dir: str = "./media"
    storage_s3_endpoint: str = ""  # e.g. http://minio:9000 (required for minio)
    storage_s3_bucket: str = ""
    storage_s3_access_key: str = ""
    storage_s3_secret_key: str = ""
    storage_s3_region: str = "us-east-1"
    media_max_upload_bytes: int = 15 * 1024 * 1024
    # Pluggable barcode lookup providers (§6): adapter names, in priority order.
    lookup_providers: list[str] = []
    # The "http" provider (lookup sidecar, compose profile "lookup"): base URL
    # of its barcode endpoint. Empty = the sidecar is not wired up; listing
    # "http" in lookup_providers without a URL fails fast at call time.
    lookup_http_url: str = ""
    lookup_http_timeout_seconds: float = 5.0
    # The "serper" provider: a Google search for the barcode restricted to the
    # open web, whose top product pages are then parsed with the add-by-URL
    # pipeline. serper.dev key (free signup ~2,500 credits); listing "serper"
    # in lookup_providers without a key fails fast at call time.
    lookup_serper_key: str = ""
    lookup_serper_timeout_seconds: float = 8.0
    # Add-by-URL fetches: e2e/CI fixture stacks set this so lookups can reach
    # the fixture store page inside the compose network. NEVER enable it where
    # untrusted users can reach the API — it disables the SSRF guard's
    # private-address rejection.
    url_lookup_allow_private_targets: bool = False
    # MySpeedPuzzling import (settings page): their documented API base.
    # Point it at https://sandbox.myspeedpuzzling.com for safe testing; the
    # e2e stack points it at the fixture routes below instead.
    msp_base_url: str = "https://myspeedpuzzling.com"
    msp_timeout_seconds: float = 15.0
    # Serves a mock MySpeedPuzzling API under /msp-fixture (fixed data, no
    # secrets) for e2e/CI. Never enable it in production — it exists so the
    # import journey is testable offline.
    msp_fixture_enabled: bool = False
    # Narrative LLM (plan §12 Phase 5): any OpenAI-compatible chat endpoint —
    # local Ollama (RECOMMENDATION_LLM_URL=http://rxps:11434/v1) or a hosted
    # API. Empty URL = narratives disabled, zero impact on anything else.
    recommendation_llm_url: str = ""
    recommendation_llm_model: str = "llama3.2"
    recommendation_llm_api_key: str = ""
    recommendation_llm_timeout_seconds: float = 20.0

    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    @property
    def postgres_dsn(self) -> str:
        """Plain DSN (no SQLAlchemy driver suffix) for psycopg-based tools (procrastinate)."""
        url = self.database_url
        for driver in ("+asyncpg", "+psycopg", "+psycopg2"):
            url = url.replace(driver, "")
        return url


@lru_cache
def get_settings() -> Settings:
    return Settings()
