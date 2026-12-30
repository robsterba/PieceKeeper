"""Admin shares (v1.1): every public link visible, with a kill switch.

Share links expose read-only data to anyone with the URL. The owner can
revoke their own; the admin can revoke anyone's — public exposure is the
instance owner's responsibility. Identity data (owner email, workspace
name) is superuser-only.
"""

import uuid

from tests.conftest import bearer, invited_user, personal_workspace

PASSWORD = "correct-horse-battery"


async def _create_share(api, tokens: dict, kind: str = "collection") -> dict:
    workspace = await personal_workspace(api, tokens)
    response = await api.post(
        "/api/v1/share",
        headers=bearer(tokens),
        json={"workspace_id": workspace["id"], "kind": kind},
    )
    assert response.status_code == 201, response.text
    return response.json()


async def test_shares_listing_requires_superuser(api, admin):
    user = await invited_user(api, admin, "shareguard", PASSWORD)

    refused = await api.get("/api/v1/admin/shares", headers=bearer(user["tokens"]))
    assert refused.status_code == 403

    anonymous = await api.get("/api/v1/admin/shares")
    assert anonymous.status_code == 401


async def test_admin_lists_shares_with_owner_and_workspace(api, admin):
    user = await invited_user(api, admin, "shareowner", PASSWORD)
    mine = await _create_share(api, user["tokens"])
    stats = await _create_share(api, user["tokens"], kind="stats")

    response = await api.get("/api/v1/admin/shares", headers=bearer(admin["tokens"]))
    assert response.status_code == 200
    rows = {row["id"]: row for row in response.json()}

    assert mine["id"] in rows
    row = rows[mine["id"]]
    assert row["kind"] == "collection"
    assert row["owner_email"] == user["email"]
    assert row["workspace_name"] == mine["workspace_name"]
    assert row["revoked_at"] is None

    assert stats["id"] in rows
    assert rows[stats["id"]]["kind"] == "stats"

    # The owner revokes their own; the link stays listed, now with a
    # revoked_at, and after every live link.
    revoked = await api.delete(f"/api/v1/share/{mine['token']}", headers=bearer(user["tokens"]))
    assert revoked.status_code == 204

    listed = await api.get("/api/v1/admin/shares", headers=bearer(admin["tokens"]))
    rows = {row["id"]: row for row in listed.json()}
    assert rows[mine["id"]]["revoked_at"] is not None
    order = [row["id"] for row in listed.json()]
    assert order.index(stats["id"]) < order.index(mine["id"])


async def test_admin_revokes_any_share_and_public_view_dies(api, admin):
    user = await invited_user(api, admin, "sharevictim", PASSWORD)
    mine = await _create_share(api, user["tokens"])

    public = await api.get(f"/api/v1/share/{mine['token']}")
    assert public.status_code == 200

    revoked = await api.delete(
        f"/api/v1/admin/shares/{mine['id']}", headers=bearer(admin["tokens"])
    )
    assert revoked.status_code == 200
    assert revoked.json()["revoked_at"] is not None

    gone = await api.get(f"/api/v1/share/{mine['token']}")
    assert gone.status_code == 404

    # Idempotent kill switch: revoking again is a no-op.
    again = await api.delete(f"/api/v1/admin/shares/{mine['id']}", headers=bearer(admin["tokens"]))
    assert again.status_code == 200


async def test_admin_revoke_unknown_share_is_404(api, admin):
    response = await api.delete(
        f"/api/v1/admin/shares/{uuid.uuid4()}", headers=bearer(admin["tokens"])
    )
    assert response.status_code == 404
    assert response.json()["detail"] == "SHARE_NOT_FOUND"
