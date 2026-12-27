"""CSV import (v0.4.0): items land in the personal workspace through the
add pipeline (barcode rows reuse catalog entries), export round-trips
losslessly, and row errors are reported instead of aborting the batch."""

import csv
import io
import uuid

import pytest

from .conftest import add_item, bearer, invited_user

PASSWORD = "correct-horse-battery"


def _csv(headers: list[str], *rows: list[str]) -> str:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(headers)
    writer.writerows(rows)
    return buffer.getvalue()


async def _upload(client, tokens, content: str):
    return await client.post(
        "/api/v1/collection/import/csv",
        headers=bearer(tokens),
        files={"file": ("collection.csv", content.encode(), "text/csv")},
    )


@pytest.fixture
async def importer(api, admin):
    return await invited_user(api, admin, "csvimport", PASSWORD)


async def test_import_creates_items_with_all_fields(api, importer):
    marker = uuid.uuid4().hex[:6]
    content = _csv(
        ["brand", "title", "piece_count", "status", "storage_location", "tags", "notes"],
        [
            f"Brand {marker}",
            f"Title {marker}",
            "1000",
            "completed",
            "Shelf 1",
            "flowers; spring",
            "Favorite",
        ],
        [f"Brand {marker}", f"Other {marker}", "500", "wishlist", "", "", ""],
    )
    response = await _upload(api, importer["tokens"], content)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report == {"imported": 2, "failed": 0, "errors": []}

    listed = await api.get(
        "/api/v1/collection/items", headers=bearer(importer["tokens"]), params={"q": marker}
    )
    items = listed.json()["items"]
    by_title = {item["puzzle"]["title"]: item for item in items}
    completed = by_title[f"Title {marker}"]
    assert completed["status"] == "completed"
    assert completed["storage_location"] == "Shelf 1"
    assert completed["notes"] == "Favorite"
    assert completed["tags"] == ["flowers", "spring"]
    assert completed["puzzle"]["piece_count"] == 1000
    assert by_title[f"Other {marker}"]["status"] == "wishlist"


async def test_barcode_rows_reuse_catalog_entries(api, admin, importer):
    barcode = f"4{uuid.uuid4().hex[:12]}"
    marker = uuid.uuid4().hex[:6]
    other = await invited_user(api, admin, "csvseed", PASSWORD)
    seeded = await add_item(
        api,
        other["tokens"],
        puzzle={
            "brand": f"Seed {marker}",
            "title": f"Seeded {marker}",
            "piece_count": 300,
            "barcode": barcode,
        },
    )

    content = _csv(
        ["brand", "title", "piece_count", "barcode"],
        [f"Other {marker}", f"Seeded {marker}", "300", barcode],
    )
    response = await _upload(api, importer["tokens"], content)
    assert response.status_code == 200
    assert response.json()["imported"] == 1

    listed = await api.get(
        "/api/v1/collection/items", headers=bearer(importer["tokens"]), params={"q": marker}
    )
    assert len(listed.json()["items"]) == 1
    imported_item = listed.json()["items"][0]
    assert imported_item["puzzle"]["id"] == seeded["puzzle"]["id"]  # dedupe, not a duplicate entry

    matches = await api.get(
        "/api/v1/catalog/puzzles", headers=bearer(importer["tokens"]), params={"barcode": barcode}
    )
    assert len(matches.json()["items"]) == 1


async def test_row_errors_are_reported_not_fatal(api, importer):
    marker = uuid.uuid4().hex[:6]
    content = _csv(
        ["Brand", "Title", "Piece_Count", "status", "borrower"],
        [f"Brand {marker}", "Good", "500", "completed", ""],
        [f"Brand {marker}", "Bad pieces", "many", "", ""],
        [f"Brand {marker}", "Bad status", "500", "floating", ""],
        [f"Brand {marker}", "Lent nowhere", "500", "lent_out", ""],
    )
    response = await _upload(api, importer["tokens"], content)
    assert response.status_code == 200
    report = response.json()
    assert report["imported"] == 1
    assert report["failed"] == 3
    assert [e["row"] for e in report["errors"]] == [2, 3, 4]
    reasons = " | ".join(e["reason"] for e in report["errors"])
    assert "piece_count" in reasons
    assert "status" in reasons
    assert "borrower" in reasons

    listed = await api.get(
        "/api/v1/collection/items", headers=bearer(importer["tokens"]), params={"q": marker}
    )
    assert [item["puzzle"]["title"] for item in listed.json()["items"]] == ["Good"]


async def test_export_import_round_trip(api, admin, importer):
    marker = uuid.uuid4().hex[:6]
    solved = await add_item(
        api,
        importer["tokens"],
        puzzle={"brand": f"Round {marker}", "title": f"Trip {marker}", "piece_count": 1500},
        status="completed",
        storage_location="Attic",
        tags=["sunset"],
        notes="Round trip",
    )
    await add_item(
        api,
        importer["tokens"],
        puzzle={"brand": f"Round {marker}", "title": f"Loan {marker}", "piece_count": 200},
        status="lent_out",
        borrower="Sam",
    )

    exported = await api.get(
        "/api/v1/collection/export",
        headers=bearer(importer["tokens"]),
        params={"format": "csv"},
    )
    assert exported.status_code == 200

    # The exporter shares the admin workspace, so the export can contain
    # other tests' items; the round trip covers only this test's marker rows.
    lines = exported.text.splitlines()
    mine = [line for line in lines[1:] if f"Round {marker}" in line]
    assert len(mine) == 2
    filtered = "\n".join([lines[0], *mine]) + "\n"

    fresh = await invited_user(api, admin, "csvfresh", PASSWORD)
    response = await _upload(api, fresh["tokens"], filtered)
    assert response.status_code == 200, response.text
    report = response.json()
    assert report == {"imported": 2, "failed": 0, "errors": []}

    listed = await api.get(
        "/api/v1/collection/items", headers=bearer(fresh["tokens"]), params={"q": marker}
    )
    by_title = {item["puzzle"]["title"]: item for item in listed.json()["items"]}
    assert by_title[f"Trip {marker}"]["status"] == "completed"
    assert by_title[f"Trip {marker}"]["storage_location"] == "Attic"
    assert by_title[f"Trip {marker}"]["tags"] == ["sunset"]
    # v0.24: the permanent completion record round-trips with the export.
    assert by_title[f"Trip {marker}"]["completed_at"] == solved["completed_at"]
    lent = by_title[f"Loan {marker}"]
    assert lent["status"] == "lent_out"
    assert lent["borrower"] == "Sam"
    assert lent["lent_out_at"]  # carried over


async def test_import_header_validation(api, importer):
    missing = _csv(["brand", "title"], ["Ravensburger", "Blossom Bounty"])
    response = await _upload(api, importer["tokens"], missing)
    assert response.status_code == 422
    assert "piece_count" in response.json()["detail"]

    no_header = "just,some,columns"
    response = await _upload(api, importer["tokens"], no_header)
    assert response.status_code == 422

    marker = uuid.uuid4().hex[:6]
    mixed_case = _csv(
        ["BRAND", "Title", "Piece_Count"],
        [f"Brand {marker}", f"Title {marker}", "500"],
    )
    response = await _upload(api, importer["tokens"], mixed_case)
    assert response.status_code == 200
    assert response.json()["imported"] == 1
