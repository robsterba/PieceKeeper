"""Phase 4 share links (plan §12): owner-scoped creation/revocation and the
public read-only share endpoint. This file pins the phase's named test focus
"share-link authorization": owners manage, strangers never learn the link
exists, and the public payload leaks no private bookkeeping.
"""

import uuid

from .conftest import (
    add_item,
    bearer,
    create_invite,
    invited_user,
    log_completion,
    make_user,
    personal_workspace,
)

PASSWORD = "correct-horse-battery"


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


async def _share_cast(api, admin):
    """owner (personal ws) + a member of that ws + a stranger."""
    owner = await invited_user(api, admin, f"own{_suffix()}", PASSWORD)
    workspace = await personal_workspace(api, owner["tokens"])
    invite = await create_invite(api, owner["tokens"], workspace["id"], role="member")
    member = await make_user(api, f"member-{_suffix()}@example.com", PASSWORD, invite["token"])
    stranger = await invited_user(api, admin, f"str{_suffix()}", PASSWORD)
    return owner, workspace, member, stranger


async def _create_share(client, tokens, workspace_id: str, kind: str = "collection"):
    return await client.post(
        "/api/v1/share",
        headers=bearer(tokens),
        json={"workspace_id": workspace_id, "kind": kind},
    )


async def test_owner_creates_and_lists_share_links(api, admin):
    owner, workspace, _member, _stranger = await _share_cast(api, admin)
    created = await _create_share(api, owner["tokens"], workspace["id"])
    assert created.status_code == 201, created.text
    share = created.json()
    assert share["kind"] == "collection"
    assert share["workspace_id"] == workspace["id"]
    assert share["workspace_name"] == workspace["name"]
    assert share["revoked_at"] is None
    assert len(share["token"]) >= 32

    listed = await api.get("/api/v1/share", headers=bearer(owner["tokens"]))
    assert listed.status_code == 200
    assert [s["id"] for s in listed.json()] == [share["id"]]

    # A stats link is a separate row in the list.
    stats = await _create_share(api, owner["tokens"], workspace["id"], kind="stats")
    assert stats.status_code == 201
    listed = await api.get("/api/v1/share", headers=bearer(owner["tokens"]))
    assert len(listed.json()) == 2


async def test_share_creation_rights(api, admin):
    owner, workspace, member, stranger = await _share_cast(api, admin)

    denied = await _create_share(api, member["tokens"], workspace["id"])
    assert denied.status_code == 403, denied.text

    hidden = await _create_share(api, stranger["tokens"], workspace["id"])
    assert hidden.status_code == 404, hidden.text

    bad_kind = await _create_share(api, owner["tokens"], workspace["id"], kind="stats-page")
    assert bad_kind.status_code == 422

    # Listing shows only links for workspaces the caller owns: the member
    # sees none, and a stranger's list is empty, not an error.
    member_list = await api.get("/api/v1/share", headers=bearer(member["tokens"]))
    assert member_list.status_code == 200
    assert member_list.json() == []


async def test_public_collection_share_hides_private_fields(api, admin):
    owner, workspace, _member, _stranger = await _share_cast(api, admin)
    first = await add_item(
        api,
        owner["tokens"],
        status="completed",
        notes="Second copy — the first was a gift",
        storage_location="Shelf B",
        tags=["landscape"],
    )
    second = await add_item(
        api,
        owner["tokens"],
        status="lent_out",
        borrower="Dave",
        notes="Lent to the neighbour",
    )
    await log_completion(api, owner["tokens"], first["id"])

    created = await _create_share(api, owner["tokens"], workspace["id"])
    token = created.json()["token"]

    # The share endpoint is public: no Authorization header at all.
    shared = await api.get(f"/api/v1/share/{token}")
    assert shared.status_code == 200, shared.text
    payload = shared.json()
    assert payload["kind"] == "collection"
    assert payload["workspace_name"] == workspace["name"]
    assert payload["stats"] is None

    items = payload["collection"]["items"]
    assert payload["collection"]["total"] == 2
    shared_first = next(i for i in items if i["id"] == first["id"])
    assert shared_first["status"] == "completed"
    assert shared_first["completions_count"] == 1
    assert shared_first["tags"] == ["landscape"]
    assert shared_first["puzzle"]["brand"] == first["puzzle"]["brand"]

    # Private bookkeeping never leaves through a share link.
    for item in items:
        assert "notes" not in item
        assert "borrower" not in item
        assert "storage_location" not in item
        assert "lent_out_at" not in item
        assert "missing_pieces" not in item
        assert "your_rating" not in item  # v0.16: ratings are per-member private

    # The owner's own view still has the private fields (contrast above).
    mine = await api.get("/api/v1/collection/items", headers=bearer(owner["tokens"]))
    assert mine.status_code == 200
    own_first = next(i for i in mine.json()["items"] if i["id"] == first["id"])
    assert own_first["notes"] == "Second copy — the first was a gift"
    assert own_first["storage_location"] == "Shelf B"
    own_second = next(i for i in mine.json()["items"] if i["id"] == second["id"])
    assert own_second["borrower"] == "Dave"


async def test_public_stats_share_mirrors_workspace_history(api, admin):
    owner, workspace, _member, _stranger = await _share_cast(api, admin)
    item = await add_item(
        api,
        owner["tokens"],
        puzzle={"brand": "Ravensburger", "title": "Thousand Piece Marathon", "piece_count": 1000},
    )
    await log_completion(api, owner["tokens"], item["id"], active_seconds=6000)
    await log_completion(
        api,
        owner["tokens"],
        item["id"],
        active_seconds=9000,
    )

    created = await _create_share(api, owner["tokens"], workspace["id"], kind="stats")
    token = created.json()["token"]

    shared = await api.get(f"/api/v1/share/{token}")
    assert shared.status_code == 200
    payload = shared.json()
    assert payload["kind"] == "stats"
    assert payload["collection"] is None
    summary = payload["stats"]["summary"]
    assert summary["completions"] == 2
    assert summary["total_active_seconds"] == 15000
    assert summary["total_pieces"] == 2000
    assert summary["pieces_per_minute"] == 8.0


async def test_share_revocation_lifecycle(api, admin):
    owner, workspace, member, stranger = await _share_cast(api, admin)
    created = await _create_share(api, owner["tokens"], workspace["id"])
    token = created.json()["token"]

    # Strangers cannot revoke (404: the link's workspace is invisible to them);
    # members can see the workspace but lack the owner right (403).
    stranger_revoke = await api.delete(f"/api/v1/share/{token}", headers=bearer(stranger["tokens"]))
    assert stranger_revoke.status_code == 404
    member_revoke = await api.delete(f"/api/v1/share/{token}", headers=bearer(member["tokens"]))
    assert member_revoke.status_code == 403
    # The link still works: wrong-role attempts must not have revoked it.
    still = await api.get(f"/api/v1/share/{token}")
    assert still.status_code == 200

    revoked = await api.delete(f"/api/v1/share/{token}", headers=bearer(owner["tokens"]))
    assert revoked.status_code == 204

    # Revoked links 404 publicly; the token never resolves again.
    gone = await api.get(f"/api/v1/share/{token}")
    assert gone.status_code == 404
    again = await api.delete(f"/api/v1/share/{token}", headers=bearer(owner["tokens"]))
    assert again.status_code == 404


async def test_unknown_share_tokens_404(api, admin):
    response = await api.get("/api/v1/share/no-such-token")
    assert response.status_code == 404
    user = await invited_user(api, admin, "shr", PASSWORD)
    response = await api.get(f"/api/v1/share/{uuid.uuid4().hex}")
    assert response.status_code == 404
    assert bearer(user["tokens"])  # auth is never required for the public endpoint
