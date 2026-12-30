import hashlib
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.modules.auth.models import RefreshToken, User


class InvalidRefreshToken(Exception):
    """The refresh token is unknown, expired, revoked, or the user is inactive."""


def _hash(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _new_raw_token() -> str:
    return secrets.token_urlsafe(48)


async def issue_refresh_token(session: AsyncSession, user: User) -> str:
    settings = get_settings()
    raw = _new_raw_token()
    session.add(
        RefreshToken(
            user_id=user.id,
            token_hash=_hash(raw),
            expires_at=datetime.now(UTC) + timedelta(seconds=settings.refresh_token_ttl_seconds),
        )
    )
    await session.commit()
    return raw


async def rotate_refresh_token(session: AsyncSession, raw: str) -> tuple[str, User]:
    """Rotate a refresh token: revoke the old one, issue a new one.

    Tabs share one refresh token, and a page with several sections firing at
    an expired access token races the rotation: the loser replays a token the
    winner revoked seconds ago. A token revoked by rotation therefore stays
    re-rotatable for a short grace window (v0.15.1) — each replay issues its
    own fresh token. Replaying anything revoked past the window (or revoked
    by logout) trips reuse detection: every active token for that user is
    revoked, forcing a fresh login everywhere.
    """
    now = datetime.now(UTC)
    token = (
        await session.execute(select(RefreshToken).where(RefreshToken.token_hash == _hash(raw)))
    ).scalar_one_or_none()
    if token is None:
        raise InvalidRefreshToken("unknown refresh token")
    if token.revoked_at is not None:
        grace = timedelta(seconds=get_settings().refresh_rotation_grace_seconds)
        within_grace = token.revoked_reason == "rotated" and now - token.revoked_at <= grace
        if not within_grace:
            await session.execute(
                update(RefreshToken)
                .where(
                    RefreshToken.user_id == token.user_id,
                    RefreshToken.revoked_at.is_(None),
                )
                .values(revoked_at=now, revoked_reason="reuse")
            )
            await session.commit()
            raise InvalidRefreshToken("refresh token already revoked")
    if token.expires_at < now:
        raise InvalidRefreshToken("refresh token expired")

    user = await session.get(User, token.user_id)
    if user is None or not user.is_active:
        raise InvalidRefreshToken("user is inactive")

    # First rotation marks the token; a grace replay keeps the original
    # revocation timestamp so the window stays bounded to one grace period
    # from the first rotation, no matter how often it is replayed.
    if token.revoked_at is None:
        token.revoked_at = now
        token.revoked_reason = "rotated"
    new_raw = _new_raw_token()
    session.add(
        RefreshToken(
            user_id=user.id,
            token_hash=_hash(new_raw),
            expires_at=now + timedelta(seconds=get_settings().refresh_token_ttl_seconds),
        )
    )
    await session.commit()
    return new_raw, user


async def revoke_refresh_token(session: AsyncSession, raw: str) -> None:
    token = (
        await session.execute(select(RefreshToken).where(RefreshToken.token_hash == _hash(raw)))
    ).scalar_one_or_none()
    if token is not None and token.revoked_at is None:
        token.revoked_at = datetime.now(UTC)
        token.revoked_reason = "logout"
        await session.commit()


async def revoke_all_refresh_tokens(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Kill every live session for one account — admin deactivation or
    password reset. Returns how many tokens were revoked."""
    now = datetime.now(UTC)
    tokens = (
        (
            await session.execute(
                select(RefreshToken).where(
                    RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None)
                )
            )
        )
        .scalars()
        .all()
    )
    for token in tokens:
        token.revoked_at = now
        token.revoked_reason = "logout"
    if tokens:
        await session.commit()
    return len(tokens)
