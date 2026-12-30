"""Admin overview (v1.1): instance-wide aggregates, counts only.

The dashboard answers "how is the instance doing" — catalog size and
verification backlog, accounts, activity, the most completed and most
owned entries. Deltas are asserted around marker data so the shared
session database never makes the counts fragile.
"""

import uuid
from datetime import date

from .conftest import add_item, bearer, invited_user, log_completion, personal_workspace

PASSWORD = "correct-horse-battery"


def _suffix() -> str:
    return uuid.uuid4().hex[:8]


async def _overview(api, tokens: dict) -> dict:
    response = await api.get("/api/v1/admin/overview", headers=bearer(tokens))
    assert response.status_code == 200, response.text
    return response.json()


async def test_overview_requires_superuser(api, admin):
    user = await invited_user(api, admin, "ov1", PASSWORD)
    refused = await api.get("/api/v1/admin/overview", headers=bearer(user["tokens"]))
    assert refused.status_code == 403

    anonymous = await api.get("/api/v1/admin/overview")
    assert anonymous.status_code == 401


async def test_overview_counts_and_top_lists_track_marker_activity(api, admin):
    before = await _overview(api, admin["tokens"])

    # One new member (account + personal workspace) contributes one entry
    # (puzzle + item), logs three completions (today), flags the entry,
    # and the admin posts one share link.
    member = await invited_user(api, admin, "ov2", PASSWORD)
    puzzle = {"brand": "Overview Brand", "title": f"Overview {_suffix()}", "piece_count": 750}
    item = await add_item(api, member["tokens"], puzzle=puzzle)
    puzzle_id = item["puzzle"]["id"]

    today = date.today().isoformat()
    await log_completion(api, member["tokens"], item["id"], finished_at=today)
    await log_completion(api, member["tokens"], item["id"], finished_at=today)
    await log_completion(api, member["tokens"], item["id"], finished_at=today)

    flagged = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle_id}/flags",
        headers=bearer(member["tokens"]),
        json={"reason": "overview marker flag"},
    )
    assert flagged.status_code == 201, flagged.text

    # The share goes on the member's own workspace — never the admin's,
    # which hosts every invited user: a link there would surface in every
    # later test's owner list (revoked or not, the list includes both).
    member_ws = await personal_workspace(api, member["tokens"])
    shared = await api.post(
        "/api/v1/share",
        headers=bearer(member["tokens"]),
        json={"workspace_id": member_ws["id"], "kind": "collection"},
    )
    assert shared.status_code == 201, shared.text

    after = await _overview(api, admin["tokens"])
    assert after["accounts"] == before["accounts"] + 1
    assert after["workspaces"] == before["workspaces"] + 1
    assert after["puzzles"] == before["puzzles"] + 1
    assert after["puzzles_unverified"] == before["puzzles_unverified"] + 1
    assert after["items"] == before["items"] + 1
    assert after["completions"] == before["completions"] + 3
    assert after["completions_last_30_days"] == before["completions_last_30_days"] + 3
    assert after["open_flags"] == before["open_flags"] + 1
    assert after["active_shares"] == before["active_shares"] + 1

    top_completed = {row["puzzle_id"]: row for row in after["top_completed"]}
    assert puzzle_id in top_completed
    assert top_completed[puzzle_id]["count"] == 3
    assert top_completed[puzzle_id]["title"] == puzzle["title"]

    top_owned = {row["puzzle_id"]: row for row in after["top_owned"]}
    assert puzzle_id in top_owned
    assert top_owned[puzzle_id]["count"] == 1

    # The database is shared across the session: resolve the flag and revoke
    # the share so the marker activity never leaks into later tests (the
    # triage list counts open flags exactly).
    dismissed = await api.delete(
        f"/api/v1/catalog/flags/{flagged.json()['id']}",
        headers=bearer(admin["tokens"]),
    )
    assert dismissed.status_code == 204, dismissed.text
    revoked = await api.delete(
        f"/api/v1/share/{shared.json()['token']}",
        headers=bearer(member["tokens"]),
    )
    assert revoked.status_code == 204, revoked.text
