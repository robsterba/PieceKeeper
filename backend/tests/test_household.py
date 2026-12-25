"""Household catalog (build brief: family-catalog): one shared collection,
per-member completions.

The visibility matrix is the heart: two members of one shared workspace see
the same items and each other's *completed* state (dates only, never times),
while times, stats, speed data, and photos stay private unless the member
switches share_stats on. Plus the join flow (existing users), the group-solve
rule, author-only mutations, and creator-scoped public stats links.
"""

import uuid

import pytest

from .conftest import (
    add_item,
    bearer,
    create_invite,
    invited_user,
    list_workspaces_helper,
    log_completion,
    login,
    personal_workspace,
)

PASSWORD = "correct-horse-battery"


# ---- Fixture helpers ---------------------------------------------------------


async def make_household(client, owner: dict, name: str = "The Puzzle House") -> dict:
    response = await client.post(
        "/api/v1/workspaces", headers=bearer(owner["tokens"]), json={"name": name}
    )
    assert response.status_code == 201, response.text
    return response.json()


async def household_invite_token(client, owner: dict, household: dict) -> str:
    invite = await create_invite(client, owner["tokens"], household["id"])
    return invite["token"]


async def accept_invite(client, tokens: dict, token: str):
    return await client.post(f"/api/v1/invites/{token}/accept", headers=bearer(tokens))


async def household_member(client, admin: dict, household: dict, prefix: str) -> dict:
    """A second member with an existing account (display name set), joined
    through the accept flow rather than registration-with-token."""
    token = await household_invite_token(client, household["owner"], household["workspace"])
    user = await invited_user(client, admin, f"{prefix}-{uuid.uuid4().hex[:6]}", PASSWORD)
    display = await client.patch(
        "/api/v1/users/me",
        headers=bearer(user["tokens"]),
        json={"display_name": prefix.title()},
    )
    assert display.status_code == 200, display.text
    response = await accept_invite(client, user["tokens"], token)
    assert response.status_code == 200, response.text
    return user


@pytest.fixture
async def household(api, admin):
    """Owner (a fresh user with a display name) + a household workspace."""
    owner = await invited_user(api, admin, f"own-{uuid.uuid4().hex[:6]}", PASSWORD)
    display = await api.patch(
        "/api/v1/users/me", headers=bearer(owner["tokens"]), json={"display_name": "Rob"}
    )
    assert display.status_code == 200, display.text
    ws = await make_household(api, owner)
    return {"owner": owner, "workspace": ws}


# ---- Workspace creation and the join flow ------------------------------------


async def test_create_household_workspace(api, admin):
    user = await invited_user(api, admin, "maker", PASSWORD)
    ws = await make_household(api, user, name="Family Shelf")
    assert ws["name"] == "Family Shelf"
    assert ws["is_personal"] is False
    assert ws["is_shared"] is True
    assert ws["role"] == "owner"
    assert ws["member_count"] == 1
    assert ws["share_stats"] is False

    listed = await list_workspaces_helper(api, user["tokens"])
    household_row = next(w for w in listed if w["id"] == ws["id"])
    assert household_row["is_personal"] is False
    assert household_row["is_shared"] is True
    assert household_row["member_count"] == 1
    # The admin's personal workspace the user was invited into is NOT a
    # household: is_personal is viewer-relative, is_shared is model-level.
    # (Regression: the add-to picker once mistook it for one.)
    invited_into = [w for w in listed if not w["is_personal"] and w["id"] != ws["id"]]
    assert all(w["is_shared"] is False for w in invited_into)
    assert next(w for w in listed if w["is_personal"])["is_shared"] is False


async def test_join_flow_existing_user_accepts_invite(api, admin, household):
    user = await invited_user(api, admin, "wife", PASSWORD)
    token = await household_invite_token(api, household["owner"], household["workspace"])

    response = await accept_invite(api, user["tokens"], token)
    assert response.status_code == 200, response.text
    joined = response.json()
    assert joined["id"] == household["workspace"]["id"]
    assert joined["role"] == "member"

    members = await api.get(
        f"/api/v1/workspaces/{household['workspace']['id']}/members",
        headers=bearer(user["tokens"]),
    )
    assert members.status_code == 200
    assert {m["role"] for m in members.json()} == {"owner", "member"}


async def test_join_flow_rejects_used_and_unknown_tokens(api, admin, household):
    user = await invited_user(api, admin, "join2", PASSWORD)
    token = await household_invite_token(api, household["owner"], household["workspace"])

    first = await accept_invite(api, user["tokens"], token)
    assert first.status_code == 200
    # Single-use: the second accept of the same token is a 404.
    again = await accept_invite(api, user["tokens"], token)
    assert again.status_code == 404
    stranger = await invited_user(api, admin, "join3", PASSWORD)
    unknown = await accept_invite(api, stranger["tokens"], "not-a-real-token")
    assert unknown.status_code == 404


async def test_join_flow_already_member_conflict(api, admin, household):
    user = await invited_user(api, admin, "join4", PASSWORD)
    token_a = await household_invite_token(api, household["owner"], household["workspace"])
    token_b = await household_invite_token(api, household["owner"], household["workspace"])
    assert (await accept_invite(api, user["tokens"], token_a)).status_code == 200
    assert (await accept_invite(api, user["tokens"], token_b)).status_code == 409


async def test_registration_via_invite_still_works(api, admin, household):
    """New users register with the token (existing path); both flows land in
    the same workspace."""
    token = await household_invite_token(api, household["owner"], household["workspace"])
    email = f"newbie-{uuid.uuid4().hex[:8]}@example.com"
    response = await api.post(
        "/api/v1/auth/register",
        json={"email": email, "password": PASSWORD, "invite_token": token},
    )
    assert response.status_code == 201, response.text
    tokens = await login(api, email, PASSWORD)
    workspaces = await list_workspaces_helper(api, tokens)
    assert household["workspace"]["id"] in [w["id"] for w in workspaces]


async def test_members_endpoint_requires_membership(api, admin, household):
    stranger = await invited_user(api, admin, "peek", PASSWORD)
    response = await api.get(
        f"/api/v1/workspaces/{household['workspace']['id']}/members",
        headers=bearer(stranger["tokens"]),
    )
    assert response.status_code == 404


# ---- The visibility matrix ---------------------------------------------------


async def test_solo_completions_and_the_household_indicator(api, admin, household):
    """Both log solo completions on the same household item: each sees both
    chips (dates), but only their own times."""
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]

    item = await add_item(api, rob["tokens"], workspace_id=household_id)
    assert item["household"] == []

    rob_completion = await log_completion(
        api, rob["tokens"], item["id"], finished_at="2026-12-01", active_seconds=3600
    )
    assert rob_completion["user_display_name"] == "Rob"
    await log_completion(
        api, wife["tokens"], item["id"], finished_at="2026-12-02", active_seconds=1800
    )

    # The indicator (both viewers, same answer): dates only, both members.
    for viewer in (rob, wife):
        detail = await api.get(
            f"/api/v1/collection/items/{item['id']}", headers=bearer(viewer["tokens"])
        )
        household_rows = detail.json()["household"]
        assert {h["display_name"] for h in household_rows} == {"Rob", "Sam"}
        assert {h["last_finished_at"] for h in household_rows} == {"2026-12-01", "2026-12-02"}
        assert all("active_seconds" not in h for h in household_rows)

    # Times stay private: each completion list shows only the viewer's rows.
    rob_list = (await api.get("/api/v1/completions", headers=bearer(rob["tokens"]))).json()
    wife_list = (await api.get("/api/v1/completions", headers=bearer(wife["tokens"]))).json()
    assert [c["active_seconds"] for c in rob_list] == [3600]
    assert [c["active_seconds"] for c in wife_list] == [1800]
    assert rob_list[0]["user_display_name"] == "Rob"


async def test_share_stats_unlocks_times_for_members(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]
    item = await add_item(api, rob["tokens"], workspace_id=household_id)
    await log_completion(
        api, rob["tokens"], item["id"], finished_at="2026-12-01", active_seconds=3600
    )

    # Private by default: Sam sees no completions and Rob's stats are 403.
    assert (await api.get("/api/v1/completions", headers=bearer(wife["tokens"]))).json() == []
    blocked = await api.get(
        f"/api/v1/stats/summary?user_id={rob['user']['id']}",
        headers=bearer(wife["tokens"]),
    )
    assert blocked.status_code == 403
    assert "private" in blocked.json()["detail"]

    # Rob switches share_stats on for this household.
    toggle = await api.patch(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(rob["tokens"]),
        json={"share_stats": True},
    )
    assert toggle.status_code == 200
    assert toggle.json()["share_stats"] is True

    # Sam now sees Rob's completion with its time, and Rob's stats/speed.
    visible = (await api.get("/api/v1/completions", headers=bearer(wife["tokens"]))).json()
    assert [c["active_seconds"] for c in visible] == [3600]
    assert visible[0]["user_display_name"] == "Rob"

    summary = await api.get(
        f"/api/v1/stats/summary?user_id={rob['user']['id']}",
        headers=bearer(wife["tokens"]),
    )
    assert summary.status_code == 200
    assert summary.json()["completions"] == 1

    speed = await api.get(
        f"/api/v1/stats/speed?user_id={rob['user']['id']}&modes=speed",
        headers=bearer(wife["tokens"]),
    )
    assert speed.status_code == 200

    # The flag is per-membership: Rob's own summary is unchanged.
    own = await api.get("/api/v1/stats/summary", headers=bearer(rob["tokens"]))
    assert own.json()["completions"] == 1

    # Toggling back re-privatizes.
    await api.patch(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(rob["tokens"]),
        json={"share_stats": False},
    )
    assert (await api.get("/api/v1/completions", headers=bearer(wife["tokens"]))).json() == []


async def test_group_solve_marks_both_completed(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]
    item = await add_item(api, rob["tokens"], workspace_id=household_id)

    # Rob logs a together-solve: group_size=2 counts for every current member.
    await log_completion(
        api,
        rob["tokens"],
        item["id"],
        finished_at="2026-12-03",
        active_seconds=5400,
        group_size=2,
    )
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(wife["tokens"]))
    rows = detail.json()["household"]
    assert {h["display_name"] for h in rows} == {"Rob", "Sam"}
    assert {h["last_finished_at"] for h in rows} == {"2026-12-03"}
    # The together row is Rob's only: Sam's completion list stays empty
    # (times private; the group marker lives in the shared indicator).
    assert (await api.get("/api/v1/completions", headers=bearer(wife["tokens"]))).json() == []


async def test_group_solve_in_personal_workspace_stays_personal(api, admin, household):
    """A group completion on the owner's personal shelf (a friend helped)
    marks nobody new: the member set is just the owner, like before."""
    rob = household["owner"]
    personal = await personal_workspace(api, rob["tokens"])
    item = await add_item(api, rob["tokens"], workspace_id=personal["id"])
    await log_completion(api, rob["tokens"], item["id"], finished_at="2026-12-04", group_size=2)
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(rob["tokens"]))
    assert [h["display_name"] for h in detail.json()["household"]] == ["Rob"]


async def test_completions_deletable_only_by_author(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    item = await add_item(api, rob["tokens"], workspace_id=household["workspace"]["id"])
    completion = await log_completion(api, rob["tokens"], item["id"])

    # Sam cannot delete Rob's completion even in the shared workspace.
    response = await api.delete(
        f"/api/v1/completions/{completion['id']}", headers=bearer(wife["tokens"])
    )
    assert response.status_code == 404
    # Rob can (author).
    assert (
        await api.delete(f"/api/v1/completions/{completion['id']}", headers=bearer(rob["tokens"]))
    ).status_code == 204


async def test_photos_follow_share_stats(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]
    item = await add_item(api, rob["tokens"], workspace_id=household_id)
    completion = await log_completion(api, rob["tokens"], item["id"])

    # Author sees his (empty) photo list; Sam cannot while stats are private.
    assert (
        await api.get(
            f"/api/v1/completions/{completion['id']}/photos", headers=bearer(rob["tokens"])
        )
    ).status_code == 200
    assert (
        await api.get(
            f"/api/v1/completions/{completion['id']}/photos", headers=bearer(wife["tokens"])
        )
    ).status_code == 404

    await api.patch(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(rob["tokens"]),
        json={"share_stats": True},
    )
    assert (
        await api.get(
            f"/api/v1/completions/{completion['id']}/photos", headers=bearer(wife["tokens"])
        )
    ).status_code == 200


async def test_personal_items_stay_invisible_between_members(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    personal = await personal_workspace(api, rob["tokens"])
    private_item = await add_item(api, rob["tokens"], workspace_id=personal["id"])

    listed = await api.get("/api/v1/collection/items?limit=200", headers=bearer(wife["tokens"]))
    assert private_item["id"] not in [i["id"] for i in listed.json()["items"]]

    detail = await api.get(
        f"/api/v1/collection/items/{private_item['id']}", headers=bearer(wife["tokens"])
    )
    assert detail.status_code == 404


# ---- Stats scoping and share links --------------------------------------------


async def test_stats_are_per_member(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    item = await add_item(api, rob["tokens"], workspace_id=household["workspace"]["id"])
    await log_completion(api, rob["tokens"], item["id"], active_seconds=3600)
    await log_completion(api, wife["tokens"], item["id"], active_seconds=1200)

    # Each member's summary counts only their own completion.
    rob_summary = (await api.get("/api/v1/stats/summary", headers=bearer(rob["tokens"]))).json()
    wife_summary = (await api.get("/api/v1/stats/summary", headers=bearer(wife["tokens"]))).json()
    assert rob_summary["completions"] == 1
    assert rob_summary["total_active_seconds"] == 3600
    assert wife_summary["completions"] == 1
    assert wife_summary["total_active_seconds"] == 1200


async def test_shared_stats_view_is_scoped_to_shared_workspaces(api, admin, household):
    """Rob shares; Sam views Rob's stats: only Rob's completions in the
    shared household — his personal shelf stays out."""
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]

    shared_item = await add_item(api, rob["tokens"], workspace_id=household_id)
    personal = await personal_workspace(api, rob["tokens"])
    private_item = await add_item(api, rob["tokens"], workspace_id=personal["id"])
    await log_completion(api, rob["tokens"], shared_item["id"], active_seconds=3600)
    await log_completion(api, rob["tokens"], private_item["id"], active_seconds=600)

    await api.patch(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(rob["tokens"]),
        json={"share_stats": True},
    )
    viewed = await api.get(
        f"/api/v1/stats/summary?user_id={rob['user']['id']}",
        headers=bearer(wife["tokens"]),
    )
    assert viewed.status_code == 200
    assert viewed.json()["completions"] == 1  # the household one only
    assert viewed.json()["total_active_seconds"] == 3600


async def test_public_stats_link_shows_creator_only(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    item = await add_item(api, rob["tokens"], workspace_id=household["workspace"]["id"])
    await log_completion(api, rob["tokens"], item["id"], active_seconds=3600)
    await log_completion(api, wife["tokens"], item["id"], active_seconds=1200)

    share = await api.post(
        "/api/v1/share",
        headers=bearer(rob["tokens"]),
        json={"workspace_id": household["workspace"]["id"], "kind": "stats"},
    )
    assert share.status_code == 201, share.text
    token = share.json()["token"]

    # Logged-out viewer: only the creator's stats (Rob's), never Sam's.
    payload = await api.get(f"/api/v1/share/{token}")
    assert payload.status_code == 200
    stats = payload.json()["stats"]["summary"]
    assert stats["completions"] == 1
    assert stats["total_active_seconds"] == 3600


# ---- Membership self-service --------------------------------------------------


async def test_share_stats_toggle_reflects_in_workspace_list(api, admin, household):
    rob = household["owner"]
    household_id = household["workspace"]["id"]

    # Own membership only: 404 for a workspace the caller isn't in.
    stranger = await invited_user(api, admin, "nosuch", PASSWORD)
    response = await api.patch(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(stranger["tokens"]),
        json={"share_stats": True},
    )
    assert response.status_code == 404

    # Toggle reflects in GET /workspaces.
    await api.patch(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(rob["tokens"]),
        json={"share_stats": True},
    )
    listed = await list_workspaces_helper(api, rob["tokens"])
    row = next(w for w in listed if w["id"] == household_id)
    assert row["share_stats"] is True


async def test_leave_household_and_owner_protection(api, admin, household):
    wife = await household_member(api, admin, household, "sam")
    household_id = household["workspace"]["id"]
    item = await add_item(api, household["owner"]["tokens"], workspace_id=household_id)

    # She sees the household item while a member.
    listed = await api.get("/api/v1/collection/items?limit=200", headers=bearer(wife["tokens"]))
    assert item["id"] in [i["id"] for i in listed.json()["items"]]

    # Members can leave; the owner cannot (deletion is out of scope).
    response = await api.delete(
        f"/api/v1/workspaces/{household_id}/membership/me", headers=bearer(wife["tokens"])
    )
    assert response.status_code == 204

    listed = await api.get("/api/v1/collection/items?limit=200", headers=bearer(wife["tokens"]))
    assert item["id"] not in [i["id"] for i in listed.json()["items"]]
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(wife["tokens"]))
    assert detail.status_code == 404

    owner_leave = await api.delete(
        f"/api/v1/workspaces/{household_id}/membership/me",
        headers=bearer(household["owner"]["tokens"]),
    )
    assert owner_leave.status_code == 409


async def test_display_name_falls_back_to_email_local_part(api, admin, household):
    """Members without a display name appear as their email prefix."""
    wife = await household_member(api, admin, household, "sam")
    token = await household_invite_token(api, household["owner"], household["workspace"])
    plain = await invited_user(api, admin, "plainjane", PASSWORD)
    assert (await accept_invite(api, plain["tokens"], token)).status_code == 200

    members = await api.get(
        f"/api/v1/workspaces/{household['workspace']['id']}/members",
        headers=bearer(wife["tokens"]),
    )
    names = {m["display_name"] for m in members.json()}
    assert "Sam" in names
    assert any(name.startswith("plainjane") for name in names)


async def test_registration_accepts_display_name(api, admin):
    """The register form's optional Name field lands on the user, and
    settings can rename later."""
    admin_ws = await personal_workspace(api, admin["tokens"])
    invite = await create_invite(api, admin["tokens"], admin_ws["id"])
    email = f"named-{uuid.uuid4().hex[:8]}@example.com"
    response = await api.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": PASSWORD,
            "invite_token": invite["token"],
            "display_name": "Robby",
        },
    )
    assert response.status_code == 201, response.text
    assert response.json()["display_name"] == "Robby"

    tokens = await login(api, email, PASSWORD)
    me = await api.patch("/api/v1/users/me", headers=bearer(tokens), json={"display_name": "Rob"})
    assert me.status_code == 200
    assert me.json()["display_name"] == "Rob"


# ---- Member check colors (v0.20) --------------------------------------------


async def test_member_color_set_validate_and_clear(api, admin):
    """The Settings picker's backing store: a palette key persists, garbage
    is rejected, and null clears (back to the default green look)."""
    user = await invited_user(api, admin, "painter", PASSWORD)

    set_blue = await api.patch(
        "/api/v1/users/me", headers=bearer(user["tokens"]), json={"color": "blue"}
    )
    assert set_blue.status_code == 200, set_blue.text
    assert set_blue.json()["color"] == "blue"

    me = await api.get("/api/v1/users/me", headers=bearer(user["tokens"]))
    assert me.json()["color"] == "blue"

    invalid = await api.patch(
        "/api/v1/users/me", headers=bearer(user["tokens"]), json={"color": "chartreuse"}
    )
    assert invalid.status_code == 422
    # The bad value did not clobber the stored one.
    assert (await api.get("/api/v1/users/me", headers=bearer(user["tokens"]))).json()[
        "color"
    ] == "blue"

    cleared = await api.patch(
        "/api/v1/users/me", headers=bearer(user["tokens"]), json={"color": None}
    )
    assert cleared.status_code == 200
    assert cleared.json()["color"] is None


async def test_member_completions_carry_colors(api, admin, household):
    """Rob is blue, Sam is purple: after each logs a completion, the item's
    household rows carry their colors — the covers grid draws one colored
    check per member from exactly this payload."""
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]

    for tokens, color in ((rob["tokens"], "blue"), (wife["tokens"], "purple")):
        set_color = await api.patch(
            "/api/v1/users/me", headers=bearer(tokens), json={"color": color}
        )
        assert set_color.status_code == 200, set_color.text

    item = await add_item(api, rob["tokens"], workspace_id=household_id)
    await log_completion(api, rob["tokens"], item["id"], finished_at="2026-12-01")
    await log_completion(api, wife["tokens"], item["id"], finished_at="2026-12-02")

    # Item detail and the collection list (what the covers grid consumes).
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(rob["tokens"]))
    listing = await api.get("/api/v1/collection/items", headers=bearer(rob["tokens"]))
    rows = detail.json()["household"] + next(
        i["household"] for i in listing.json()["items"] if i["id"] == item["id"]
    )
    by_name = {h["display_name"]: h["color"] for h in rows}
    assert by_name == {"Rob": "blue", "Sam": "purple"}


async def test_unset_member_color_is_null_not_garbage(api, admin, household):
    """Members who never chose a color report null; the UI renders the
    default green check for them."""
    rob = household["owner"]
    household_id = household["workspace"]["id"]
    item = await add_item(api, rob["tokens"], workspace_id=household_id)
    await log_completion(api, rob["tokens"], item["id"])
    detail = await api.get(f"/api/v1/collection/items/{item['id']}", headers=bearer(rob["tokens"]))
    assert [(h["display_name"], h["color"]) for h in detail.json()["household"]] == [("Rob", None)]


async def test_members_list_includes_colors(api, admin, household):
    """The Settings household card swatches read the member list."""
    wife = await household_member(api, admin, household, "sam")
    rob = household["owner"]
    household_id = household["workspace"]["id"]
    set_blue = await api.patch(
        "/api/v1/users/me", headers=bearer(rob["tokens"]), json={"color": "blue"}
    )
    assert set_blue.status_code == 200

    members = await api.get(
        f"/api/v1/workspaces/{household_id}/members", headers=bearer(wife["tokens"])
    )
    assert members.status_code == 200
    by_email = {m["email"]: m["color"] for m in members.json()}
    assert by_email[rob["user"]["email"]] == "blue"
    assert by_email[wife["user"]["email"]] is None
