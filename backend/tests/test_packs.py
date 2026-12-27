"""Multi-puzzle packages (v0.23): one retail box, several distinct puzzles.

Members are sibling catalog rows sharing the box facts (barcode, image,
brand, title), each with its own piece count and optional label; each gets
its own collection item so it lives its own lifecycle. Covers the pack add
endpoint, the catalog dedupe rules around pack barcodes, siblings, the
duplicate guard's pack fields, and the CSV round trip.
"""

import csv
import io
import uuid

import pytest

from tests.conftest import add_item, bearer, invited_user

PASSWORD = "puzzlelover123"


@pytest.fixture(scope="session")
async def packer(api, admin):
    return await invited_user(api, admin, "packs", PASSWORD)


def _pack_payload(
    barcode: str,
    members: list[dict],
    **overrides,
) -> dict:
    payload = {
        "pack": {
            "brand": "Box Brand",
            "title": f"Box Title {uuid.uuid4().hex[:6]}",
            "barcode": barcode,
        },
        "members": members,
        "status": "unopened",
        "storage_location": "Shelf P",
        "tags": ["boxset"],
    }
    payload.update(overrides)
    return payload


async def _add_pack(api, tokens: dict, payload: dict):
    return await api.post(
        "/api/v1/collection/items/pack",
        headers=bearer(tokens),
        json=payload,
    )


async def test_add_pack_creates_one_catalog_row_and_item_per_member(api, packer):
    barcode = f"401{uuid.uuid4().hex[:10]}"
    title = f"Farm Friends {uuid.uuid4().hex[:6]}"
    response = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(
            barcode,
            [
                {"piece_count": 500, "label": "Cow"},
                {"piece_count": 500, "label": "Pig"},
                {"piece_count": 1000},
            ],
        )
        | {"pack": {"brand": "Box Brand", "title": title, "barcode": barcode}},
    )
    assert response.status_code == 201, response.text
    items = response.json()["items"]
    assert len(items) == 3

    # Every member: own item, own piece count and label, shared box facts.
    assert [item["puzzle"]["pack_index"] for item in items] == [1, 2, 3]
    assert [item["puzzle"]["piece_count"] for item in items] == [500, 500, 1000]
    assert [item["puzzle"]["pack_label"] for item in items] == ["Cow", "Pig", None]
    for item in items:
        assert item["puzzle"]["pack_size"] == 3
        assert item["puzzle"]["barcode"] == barcode
        assert item["puzzle"]["brand"] == "Box Brand"
        assert item["puzzle"]["title"] == title
        assert item["status"] == "unopened"
        assert item["storage_location"] == "Shelf P"
        assert item["tags"] == ["boxset"]

    # The box shows up as three cards, not one.
    listed = await api.get(
        "/api/v1/collection/items",
        headers=bearer(packer["tokens"]),
        params={"q": title},
    )
    assert listed.json()["total"] == 3


async def test_a_second_box_reuses_the_catalog_members(api, packer):
    barcode = f"402{uuid.uuid4().hex[:10]}"
    members = [{"piece_count": 500}, {"piece_count": 1000}]
    first = await _add_pack(api, packer["tokens"], _pack_payload(barcode, members))
    assert first.status_code == 201
    first_puzzle_ids = {item["puzzle"]["id"] for item in first.json()["items"]}

    second = await _add_pack(api, packer["tokens"], _pack_payload(barcode, members))
    assert second.status_code == 201, second.text
    items = second.json()["items"]
    assert {item["puzzle"]["id"] for item in items} == first_puzzle_ids

    # Two copies owned, one catalog entry per member.
    search = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(packer["tokens"]),
        params={"barcode": barcode},
    )
    assert search.json()["total"] == 2


async def test_pack_add_refuses_barcode_conflicts(api, packer):
    # A barcode already catalogued as a single puzzle is not a pack.
    single = await add_item(
        api,
        packer["tokens"],
        puzzle={
            "brand": "B",
            "title": "T",
            "piece_count": 100,
            "barcode": f"400{uuid.uuid4().hex[:10]}",
        },
    )
    taken = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(single["puzzle"]["barcode"], [{"piece_count": 100}, {"piece_count": 100}]),
    )
    assert taken.status_code == 409
    assert "BARCODE_TAKEN_SINGLE" in taken.json()["detail"]

    # A known pack whose contents disagree with the catalog.
    barcode = f"403{uuid.uuid4().hex[:10]}"
    await _add_pack(
        api, packer["tokens"], _pack_payload(barcode, [{"piece_count": 500}, {"piece_count": 500}])
    )
    mismatch = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(barcode, [{"piece_count": 500}, {"piece_count": 1000}]),
    )
    assert mismatch.status_code == 409
    assert "PACK_CONTENTS_MISMATCH" in mismatch.json()["detail"]


async def test_pack_add_validates_members_and_status(api, packer):
    barcode = f"404{uuid.uuid4().hex[:10]}"
    lone = await _add_pack(api, packer["tokens"], _pack_payload(barcode, [{"piece_count": 500}]))
    assert lone.status_code == 422  # a pack is two or more

    lent = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(
            f"405{uuid.uuid4().hex[:10]}",
            [{"piece_count": 500}, {"piece_count": 500}],
            status="lent_out",
        ),
    )
    assert lent.status_code == 422  # borrower required
    assert "borrower is required" in lent.text


async def test_a_plain_single_cannot_latch_onto_a_pack_barcode(api, packer):
    barcode = f"406{uuid.uuid4().hex[:10]}"
    pack = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(barcode, [{"piece_count": 500}, {"piece_count": 500, "label": "Pig"}]),
    )
    assert pack.status_code == 201
    member_two = next(item for item in pack.json()["items"] if item["puzzle"]["pack_index"] == 2)

    # A plain add with the pack barcode must not collapse onto a member.
    plain = await api.post(
        "/api/v1/collection/items",
        headers=bearer(packer["tokens"]),
        json={
            "puzzle": {
                "brand": "Box Brand",
                "title": "Whatever",
                "piece_count": 500,
                "barcode": barcode,
            },
            "status": "unopened",
        },
    )
    assert plain.status_code == 422
    assert "PACK_BARCODE" in plain.json()["detail"]

    # But naming the member reuses its catalog row (the box bought twice,
    # or a lone member acquired on its own).
    targeted = await api.post(
        "/api/v1/collection/items",
        headers=bearer(packer["tokens"]),
        json={
            "puzzle": {
                "brand": "Box Brand",
                "title": member_two["puzzle"]["title"],
                "piece_count": 500,
                "barcode": barcode,
                "pack_index": 2,
                "pack_size": 2,
                "pack_label": "Pig",
            },
            "status": "unopened",
        },
    )
    assert targeted.status_code == 201, targeted.text
    assert targeted.json()["puzzle"]["id"] == member_two["puzzle"]["id"]


async def test_pack_siblings_list_the_other_members_only(api, admin, packer):
    barcode = f"407{uuid.uuid4().hex[:10]}"
    pack = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(
            barcode,
            [{"piece_count": 500, "label": "Cow"}, {"piece_count": 500, "label": "Pig"}],
        ),
    )
    items = pack.json()["items"]

    siblings = await api.get(
        f"/api/v1/collection/items/{items[0]['id']}/siblings",
        headers=bearer(packer["tokens"]),
    )
    assert siblings.status_code == 200
    body = siblings.json()
    assert [item["puzzle"]["pack_label"] for item in body["items"]] == ["Pig"]
    assert body["total"] == 1

    # A single puzzle has nothing to relate.
    single = await add_item(
        api, packer["tokens"], puzzle={"brand": "B", "title": "T2", "piece_count": 100}
    )
    none = await api.get(
        f"/api/v1/collection/items/{single['id']}/siblings",
        headers=bearer(packer["tokens"]),
    )
    assert none.json() == {"items": [], "total": 0}

    # Another household's copy is not this user's sibling.
    stranger = await invited_user(api, admin, f"sib{uuid.uuid4().hex[:6]}", PASSWORD)
    foreign = await api.get(
        f"/api/v1/collection/items/{items[0]['id']}/siblings",
        headers=bearer(stranger["tokens"]),
    )
    assert foreign.status_code == 404


async def test_duplicates_carry_pack_fields(api, packer):
    barcode = f"408{uuid.uuid4().hex[:10]}"
    pack = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(
            barcode,
            [{"piece_count": 500, "label": "Cow"}, {"piece_count": 500, "label": "Pig"}],
        ),
    )
    items = pack.json()["items"]

    found = await api.get(
        "/api/v1/collection/duplicates",
        headers=bearer(packer["tokens"]),
        params={"barcode": barcode},
    )
    assert found.status_code == 200
    entries = found.json()["items"]
    assert {entry["id"] for entry in entries} == {item["id"] for item in items}
    assert all(entry["pack_size"] == 2 for entry in entries)
    assert {entry["pack_label"] for entry in entries} == {"Cow", "Pig"}


async def test_csv_export_and_import_round_trip_pack_columns(api, packer):
    barcode = f"409{uuid.uuid4().hex[:10]}"
    pack = await _add_pack(
        api,
        packer["tokens"],
        _pack_payload(
            barcode,
            [{"piece_count": 500, "label": "Cow"}, {"piece_count": 1000, "label": "Barn"}],
        ),
    )
    assert pack.status_code == 201

    exported = await api.get(
        "/api/v1/collection/export",
        headers=bearer(packer["tokens"]),
        params={"format": "csv"},
    )
    rows = list(csv.DictReader(io.StringIO(exported.text)))
    pack_rows = [row for row in rows if row["barcode"] == barcode]
    assert len(pack_rows) == 2
    by_index = {int(row["pack_index"]): row for row in pack_rows}
    assert by_index[1]["pack_size"] == "2"
    assert by_index[1]["pack_label"] == "Cow"
    assert by_index[2]["piece_count"] == "1000"
    assert by_index[2]["pack_label"] == "Barn"

    # Re-importing the exported pack reuses the catalog rows (no forks).
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, fieldnames=list(rows[0].keys()))
    writer.writeheader()
    writer.writerows(pack_rows)
    imported = await api.post(
        "/api/v1/collection/import/csv",
        headers=bearer(packer["tokens"]),
        files={"file": ("collection.csv", buffer.getvalue().encode(), "text/csv")},
    )
    assert imported.status_code == 200, imported.text
    report = imported.json()
    assert report["imported"] == 2
    assert report["failed"] == 0

    search = await api.get(
        "/api/v1/catalog/puzzles",
        headers=bearer(packer["tokens"]),
        params={"barcode": barcode},
    )
    assert search.json()["total"] == 2  # still one row per member
