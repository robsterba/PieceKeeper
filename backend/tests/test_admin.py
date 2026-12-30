"""Admin area: account management for superusers.

The accounts list and the admin flag exist so an instance owner can see who
signed up and hand out (or take back) admin rights. Two guards keep the
instance sane: nobody flips their own flag, and the last superuser cannot be
demoted. v1.1 adds the rest of the toolkit: email search, the per-account
drill-down (memberships and aggregate counts), deactivation that kills
sessions with the account, an admin-set password reset, and display-name
fixes. Emails are never rewritten — the address is the login identity.
"""

import uuid

from tests.conftest import ADMIN_EMAIL, bearer, invited_user


async def test_regular_users_are_locked_out(api, admin):
    user = await invited_user(api, admin, "admin", "password123")

    listing = await api.get("/api/v1/admin/users", headers=bearer(user["tokens"]))
    assert listing.status_code == 403
    promote = await api.patch(
        f"/api/v1/admin/users/{uuid.uuid4()}",
        headers=bearer(user["tokens"]),
        json={"is_superuser": True},
    )
    assert promote.status_code == 403


async def test_superuser_lists_accounts(api, admin):
    user = await invited_user(api, admin, "listed", "password123")

    response = await api.get("/api/v1/admin/users", headers=bearer(admin["tokens"]))
    assert response.status_code == 200
    body = response.json()
    accounts = body["items"]
    by_email = {account["email"]: account for account in accounts}

    admin_row = by_email[ADMIN_EMAIL]
    assert admin_row["is_superuser"] is True
    assert admin_row["display_name"] is not None or admin_row["email"] == ADMIN_EMAIL

    user_row = by_email[user["user"]["email"]]
    assert user_row["is_superuser"] is False
    assert user_row["is_active"] is True
    assert "created_at" in user_row
    # Oldest first: the bootstrap owner anchors the list, and the total
    # covers at least everyone this test knows about.
    assert accounts[0]["email"] == ADMIN_EMAIL
    assert body["total"] >= len(accounts)


async def test_account_list_pages_without_losing_anybody(api, admin):
    # Three invitees plus the owner: a page of two walks the whole list.
    first = await invited_user(api, admin, "pageone", "password123")
    second = await invited_user(api, admin, "pagetwo", "password123")
    third = await invited_user(api, admin, "pagethree", "password123")

    page_one = await api.get(
        "/api/v1/admin/users", params={"limit": 2}, headers=bearer(admin["tokens"])
    )
    assert page_one.status_code == 200
    body = page_one.json()
    assert len(body["items"]) == 2
    assert body["total"] >= 4  # owner + three invitees, shared db adds more

    page_two = await api.get(
        "/api/v1/admin/users",
        params={"limit": 2, "offset": 2},
        headers=bearer(admin["tokens"]),
    )
    assert page_two.status_code == 200
    emails = {row["email"] for row in body["items"]}
    more = {row["email"] for row in page_two.json()["items"]}
    assert not (emails & more), "adjacent pages must not overlap"

    # Walking every page of the narrowed list sees all three invitees.
    seen: set[str] = set()
    offset = 0
    while True:
        response = await api.get(
            "/api/v1/admin/users",
            params={"q": "page", "limit": 2, "offset": offset},
            headers=bearer(admin["tokens"]),
        )
        assert response.status_code == 200
        items = response.json()["items"]
        seen.update(row["email"] for row in items)
        offset += len(items)
        if len(items) < 2:
            break
    assert {
        first["user"]["email"],
        second["user"]["email"],
        third["user"]["email"],
    } <= seen


async def test_superuser_promotes_and_demotes(api, admin):
    user = await invited_user(api, admin, "promoted", "password123")

    promoted = await api.patch(
        f"/api/v1/admin/users/{user['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": True},
    )
    assert promoted.status_code == 200
    assert promoted.json()["is_superuser"] is True

    demoted = await api.patch(
        f"/api/v1/admin/users/{user['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": False},
    )
    assert demoted.status_code == 200
    assert demoted.json()["is_superuser"] is False

    # The promoted-then-demoted account can log in normally throughout.
    login = await api.post(
        "/api/v1/auth/login",
        json={"email": user["email"], "password": "password123"},
    )
    assert login.status_code == 200


async def test_cannot_flip_own_admin_flag(api, admin):
    # A second superuser keeps the last-superuser guard out of the way so
    # the self-modification guard is what fires.
    helper = await invited_user(api, admin, "selfguard", "password123")
    promoted = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": True},
    )
    assert promoted.status_code == 200

    response = await api.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": False},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "ADMIN_SELF_MODIFICATION"

    restore = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": False},
    )
    assert restore.status_code == 200


async def test_last_superuser_cannot_be_demoted(api, admin):
    # Promote a helper, demote the original owner — the helper is now the
    # only admin, and demoting them (by anyone, including themselves)
    # would leave the instance unadministered.
    helper = await invited_user(api, admin, "secondadmin", "password123")
    promoted = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": True},
    )
    assert promoted.status_code == 200

    demoted = await api.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=bearer(helper["tokens"]),
        json={"is_superuser": False},
    )
    assert demoted.status_code == 200

    last = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(helper["tokens"]),
        json={"is_superuser": False},
    )
    assert last.status_code == 403
    assert last.json()["detail"] == "ADMIN_LAST_SUPERUSER"

    # Restore the session owner for the rest of the suite, and demote the
    # helper: a leftover superuser would defeat the last-superuser guard
    # for every test that runs after this one.
    restore = await api.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=bearer(helper["tokens"]),
        json={"is_superuser": True},
    )
    assert restore.status_code == 200
    demote_helper = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": False},
    )
    assert demote_helper.status_code == 200


async def test_unknown_account_is_404(api, admin):
    response = await api.patch(
        f"/api/v1/admin/users/{uuid.uuid4()}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": True},
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "USER_NOT_FOUND"


async def test_admin_endpoints_require_auth(api):
    listing = await api.get("/api/v1/admin/users")
    assert listing.status_code == 401


async def test_account_search_narrows_by_email(api, admin):
    user = await invited_user(api, admin, "findme", "password123")

    response = await api.get(
        "/api/v1/admin/users", params={"q": user["email"][:14]}, headers=bearer(admin["tokens"])
    )
    assert response.status_code == 200
    body = response.json()
    assert [account["email"] for account in body["items"]] == [user["user"]["email"]]
    assert body["total"] == 1


async def test_account_detail_shows_memberships_and_counts(api, admin):
    from tests.conftest import add_item, log_completion

    user = await invited_user(api, admin, "detail", "password123")
    item = await add_item(api, user["tokens"])
    await log_completion(api, user["tokens"], item["id"])

    response = await api.get(
        f"/api/v1/admin/users/{user['user']['id']}", headers=bearer(admin["tokens"])
    )
    assert response.status_code == 200
    detail = response.json()
    assert detail["email"] == user["user"]["email"]

    # An invited member belongs to their personal workspace (owner) and the
    # admin's personal workspace (member — the invite target).
    assert len(detail["memberships"]) == 2
    assert all(m["is_personal"] for m in detail["memberships"])
    roles = sorted(m["role"] for m in detail["memberships"])
    assert roles == ["member", "owner"]

    assert detail["items"] == 1
    assert detail["completions"] == 1


async def test_deactivation_kills_sessions_and_login(api, admin):
    user = await invited_user(api, admin, "deactivate", "password123")

    deactivated = await api.patch(
        f"/api/v1/admin/users/{user['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_active": False},
    )
    assert deactivated.status_code == 200
    assert deactivated.json()["is_active"] is False

    # Sessions die with the account: the refresh token is revoked, so the
    # next refresh fails — not just new logins.
    refresh = await api.post(
        "/api/v1/auth/refresh", json={"refresh_token": user["tokens"]["refresh_token"]}
    )
    assert refresh.status_code == 401

    login = await api.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "password123"}
    )
    assert login.status_code == 401

    reactivated = await api.patch(
        f"/api/v1/admin/users/{user['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_active": True},
    )
    assert reactivated.status_code == 200
    assert reactivated.json()["is_active"] is True

    back = await api.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "password123"}
    )
    assert back.status_code == 200


async def test_self_deactivation_is_refused(api, admin):
    helper = await invited_user(api, admin, "selfdeact", "password123")
    promoted = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": True},
    )
    assert promoted.status_code == 200

    response = await api.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_active": False},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "ADMIN_SELF_DEACTIVATION"

    restore = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": False},
    )
    assert restore.status_code == 200


async def test_last_superuser_cannot_be_deactivated(api, admin):
    helper = await invited_user(api, admin, "lastdeact", "password123")
    promoted = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"is_superuser": True},
    )
    assert promoted.status_code == 200

    demoted = await api.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=bearer(helper["tokens"]),
        json={"is_superuser": False},
    )
    assert demoted.status_code == 200

    # The helper is now the only admin: deactivating themselves (like
    # demoting themselves) would leave the instance unadministered.
    response = await api.patch(
        f"/api/v1/admin/users/{helper['user']['id']}",
        headers=bearer(helper["tokens"]),
        json={"is_active": False},
    )
    assert response.status_code == 403
    assert response.json()["detail"] == "ADMIN_LAST_SUPERUSER"

    restore = await api.patch(
        f"/api/v1/admin/users/{admin['user']['id']}",
        headers=bearer(helper["tokens"]),
        json={"is_superuser": True},
    )
    assert restore.status_code == 200


async def test_password_reset_sets_new_password_and_kills_sessions(api, admin):
    user = await invited_user(api, admin, "reset", "password123")

    reset = await api.post(
        f"/api/v1/admin/users/{user['user']['id']}/reset-password",
        headers=bearer(admin["tokens"]),
        json={"password": "brand-new-password-1"},
    )
    assert reset.status_code == 200

    old_login = await api.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "password123"}
    )
    assert old_login.status_code == 401

    # The old session died with the reset: the pre-reset refresh token no
    # longer rotates.
    refresh = await api.post(
        "/api/v1/auth/refresh", json={"refresh_token": user["tokens"]["refresh_token"]}
    )
    assert refresh.status_code == 401

    new_login = await api.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "brand-new-password-1"}
    )
    assert new_login.status_code == 200


async def test_password_reset_enforces_the_registration_rule(api, admin):
    user = await invited_user(api, admin, "tooshort", "password123")

    response = await api.post(
        f"/api/v1/admin/users/{user['user']['id']}/reset-password",
        headers=bearer(admin["tokens"]),
        json={"password": "short"},
    )
    assert response.status_code == 422


async def test_display_name_fix(api, admin):
    user = await invited_user(api, admin, "rename", "password123")

    response = await api.patch(
        f"/api/v1/admin/users/{user['user']['id']}",
        headers=bearer(admin["tokens"]),
        json={"display_name": "Fixed Name"},
    )
    assert response.status_code == 200
    assert response.json()["display_name"] == "Fixed Name"

    # The account still logs in with its original credentials.
    login = await api.post(
        "/api/v1/auth/login", json={"email": user["email"], "password": "password123"}
    )
    assert login.status_code == 200
