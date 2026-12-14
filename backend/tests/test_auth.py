"""Auth flows: bootstrap superuser, invite mode, login/refresh/logout, /me.

The `admin` fixture performs the very first registration of the session; every
test here depends on it so ordering stays deterministic.
"""

import uuid
from datetime import UTC, datetime, timedelta

from httpx import ASGITransport, AsyncClient
from sqlalchemy import update

from app.core.config import get_settings
from app.core.db import get_session_factory
from app.modules.auth.models import RefreshToken, User
from app.modules.workspace.models import Invite
from tests.conftest import (
    ADMIN_EMAIL,
    bearer,
    create_invite,
    login,
    make_user,
    personal_workspace,
    register_user,
)


def _email(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}@example.com"


async def test_bootstrap_admin_can_use_me(api, admin):
    response = await api.get("/api/v1/users/me", headers=bearer(admin["tokens"]))
    assert response.status_code == 200
    assert response.json()["email"] == ADMIN_EMAIL


async def test_register_requires_invite_after_bootstrap(api, admin):
    response = await register_user(api, _email("noinvite"), "password123")
    assert response.status_code == 422
    assert response.json()["detail"] == "REGISTRATION_INVITE_REQUIRED"


async def test_register_rejects_invalid_invite(api, admin):
    response = await register_user(
        api, _email("badinvite"), "password123", invite_token="not-a-real-token"
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "REGISTRATION_INVITE_INVALID"


async def test_weak_password_rejected_and_invite_survives(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    email = _email("weak")

    response = await register_user(api, email, "short", invite_token=invite["token"])
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "REGISTER_INVALID_PASSWORD"

    # The failed registration must not consume the invite.
    retry = await register_user(api, email, "longenough123", invite_token=invite["token"])
    assert retry.status_code == 201
    assert retry.json()["is_superuser"] is False


async def test_duplicate_email_rejected(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])

    response = await register_user(api, ADMIN_EMAIL, "whatever123", invite_token=invite["token"])
    assert response.status_code == 400
    assert response.json()["detail"] == "REGISTER_USER_ALREADY_EXISTS"

    # The invite is still usable for a different email.
    await make_user(api, _email("dupok"), "whatever123", invite["token"])


async def test_register_with_invite_joins_workspace(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    bob = await make_user(api, _email("joins"), "bobpassword123", invite["token"])

    response = await api.get("/api/v1/workspaces", headers=bearer(bob["tokens"]))
    assert response.status_code == 200
    workspaces = {w["id"]: w for w in response.json()}
    assert len(workspaces) == 2

    invited = workspaces[workspace["id"]]
    assert invited["role"] == "member"
    assert invited["member_count"] >= 2  # grows as other invite tests run

    personal = [w for w in workspaces.values() if w["is_personal"]]
    assert len(personal) == 1
    assert personal[0]["role"] == "owner"
    assert personal[0]["member_count"] == 1

    # The owner sees the new member too.
    response = await api.get("/api/v1/workspaces", headers=bearer(admin["tokens"]))
    admin_view = {w["id"]: w for w in response.json()}
    assert admin_view[workspace["id"]]["member_count"] >= 2


async def test_invite_is_single_use(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])

    await make_user(api, _email("firstuser"), "password123", invite["token"])
    response = await register_user(
        api, _email("seconduser"), "password123", invite_token=invite["token"]
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "REGISTRATION_INVITE_INVALID"


async def test_expired_invite_rejected(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])

    factory = get_session_factory()
    async with factory() as session:
        await session.execute(
            update(Invite)
            .where(Invite.id == invite["id"])
            .values(expires_at=datetime.now(UTC) - timedelta(days=1))
        )
        await session.commit()

    response = await register_user(api, _email("late"), "password123", invite_token=invite["token"])
    assert response.status_code == 403


async def test_login_failures(api, admin):
    wrong = await api.post(
        "/api/v1/auth/login", json={"email": ADMIN_EMAIL, "password": "wrong-password"}
    )
    assert wrong.status_code == 401

    unknown = await api.post(
        "/api/v1/auth/login", json={"email": "ghost@nowhere.example.com", "password": "x" * 12}
    )
    assert unknown.status_code == 401


async def test_me_requires_auth(api, admin):
    response = await api.get("/api/v1/users/me")
    assert response.status_code == 401


async def test_refresh_rotation_grace_and_reuse_detection(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    email = _email("rotating")
    carol = await make_user(api, email, "carolpassword123", invite["token"])

    first = await api.post(
        "/api/v1/auth/refresh", json={"refresh_token": carol["tokens"]["refresh_token"]}
    )
    assert first.status_code == 200
    rotated = first.json()["refresh_token"]
    assert rotated != carol["tokens"]["refresh_token"]

    # A tab that lost the rotation race replays the just-rotated token: within
    # the grace window it re-rotates instead of tripping reuse detection (v0.15.1).
    replay = await api.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": carol["tokens"]["refresh_token"]},
    )
    assert replay.status_code == 200
    replayed = replay.json()["refresh_token"]
    assert replayed not in {carol["tokens"]["refresh_token"], rotated}

    # The winner's token still works — the grace replay caused no cascade.
    winner = await api.post("/api/v1/auth/refresh", json={"refresh_token": rotated})
    assert winner.status_code == 200

    # Past the grace window a replay is theft-shaped: 401 and every active
    # token for the user dies (reuse detection).
    factory = get_session_factory()
    async with factory() as session:
        await session.execute(
            update(RefreshToken)
            .where(
                RefreshToken.user_id == carol["user"]["id"],
                RefreshToken.revoked_reason == "rotated",
            )
            .values(
                revoked_at=datetime.now(UTC)
                - timedelta(seconds=get_settings().refresh_rotation_grace_seconds + 1)
            )
        )
        await session.commit()
    late_replay = await api.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": carol["tokens"]["refresh_token"]},
    )
    assert late_replay.status_code == 401
    cascaded = await api.post("/api/v1/auth/refresh", json={"refresh_token": rotated})
    assert cascaded.status_code == 401

    # The account is not locked; a fresh login works.
    fresh = await login(api, email, "carolpassword123")
    assert fresh["access_token"]


async def test_logout_revocation_gets_no_grace(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    eve = await make_user(api, _email("loggedout"), "evepassword123", invite["token"])

    logout = await api.post(
        "/api/v1/auth/logout", json={"refresh_token": eve["tokens"]["refresh_token"]}
    )
    assert logout.status_code == 204

    # Logging out is absolute: replaying the token inside the grace window
    # must not re-open the session.
    replay = await api.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": eve["tokens"]["refresh_token"]},
    )
    assert replay.status_code == 401


async def test_refresh_garbage_token(api, admin):
    response = await api.post("/api/v1/auth/refresh", json={"refresh_token": "nonsense"})
    assert response.status_code == 401


async def test_refresh_expired_token(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    dave = await make_user(api, _email("expiredrt"), "davepassword123", invite["token"])

    factory = get_session_factory()
    async with factory() as session:
        await session.execute(
            update(RefreshToken)
            .where(RefreshToken.user_id == dave["user"]["id"])
            .values(expires_at=datetime.now(UTC) - timedelta(days=30))
        )
        await session.commit()

    response = await api.post(
        "/api/v1/auth/refresh", json={"refresh_token": dave["tokens"]["refresh_token"]}
    )
    assert response.status_code == 401


async def test_logout_revokes_refresh_token(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    erin = await make_user(api, _email("loggingout"), "erinpassword123", invite["token"])

    logout = await api.post(
        "/api/v1/auth/logout", json={"refresh_token": erin["tokens"]["refresh_token"]}
    )
    assert logout.status_code == 204

    response = await api.post(
        "/api/v1/auth/refresh", json={"refresh_token": erin["tokens"]["refresh_token"]}
    )
    assert response.status_code == 401


async def test_refresh_rejected_for_inactive_user(api, admin):
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    frank = await make_user(api, _email("inactive"), "frankpassword123", invite["token"])

    factory = get_session_factory()
    async with factory() as session:
        await session.execute(
            update(User).where(User.id == uuid.UUID(frank["user"]["id"])).values(is_active=False)
        )
        await session.commit()

    response = await api.post(
        "/api/v1/auth/refresh", json={"refresh_token": frank["tokens"]["refresh_token"]}
    )
    assert response.status_code == 401
    assert response.json()["detail"] == "user is inactive"


async def test_registration_mode_open(api, admin, monkeypatch):
    """Open mode: anyone registers without a token; a supplied token is
    still honored (family join) and a bad one still rejected.

    The session DB already has users, so these registrations are not the
    first-account bootstrap superuser."""
    workspace = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], workspace["id"])
    monkeypatch.setenv("REGISTRATION_MODE", "open")
    get_settings.cache_clear()
    try:
        from app.core.app import create_app

        open_app = create_app()
        transport = ASGITransport(app=open_app)
        async with AsyncClient(transport=transport, base_url="http://test") as c:
            # No token: anyone can create an account.
            response = await c.post(
                "/api/v1/auth/register",
                json={"email": _email("openmode"), "password": "password123"},
            )
            assert response.status_code == 201, response.text
            assert response.json()["is_superuser"] is False

            # A token is optional but honored: it joins the family catalog.
            joiner = _email("openjoin")
            response = await c.post(
                "/api/v1/auth/register",
                json={
                    "email": joiner,
                    "password": "password123",
                    "invite_token": invite["token"],
                },
            )
            assert response.status_code == 201, response.text
            tokens = await login(c, joiner, "password123")
            response = await c.get("/api/v1/workspaces", headers=bearer(tokens))
            assert response.status_code == 200
            workspaces = {w["id"]: w for w in response.json()}
            assert workspaces[workspace["id"]]["role"] == "member"

            # A bogus token is rejected rather than ignored.
            response = await c.post(
                "/api/v1/auth/register",
                json={
                    "email": _email("openbad"),
                    "password": "password123",
                    "invite_token": "not-a-real-token",
                },
            )
            assert response.status_code == 403
            assert response.json()["detail"] == "REGISTRATION_INVITE_INVALID"
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()
