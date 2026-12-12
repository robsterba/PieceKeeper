"""Box images (v0.4.0): upload rights mirror catalog corrections (superuser
any, contributor own-unverified), the public media route serves logged-out,
re-upload replaces, and ingest strips metadata like the photo pipeline."""

import io
import uuid

import pytest
from PIL import Image

from .conftest import add_item, bearer, invited_user

PASSWORD = "correct-horse-battery"


def png_bytes(width=64, height=48, color=(120, 40, 200)) -> bytes:
    image = Image.new("RGB", (width, height), color)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def noisy_png_bytes(width=300, height=300) -> bytes:
    """Random-noise PNG: incompressible, so it reliably exceeds the test cap."""
    image = Image.effect_noise((width, height), 60).convert("RGB")
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


async def _upload(client, tokens, puzzle_id, data, filename="box.png"):
    return await client.post(
        f"/api/v1/catalog/puzzles/{puzzle_id}/image",
        headers=bearer(tokens),
        files={"file": (filename, data, "image/png")},
    )


@pytest.fixture
async def owner(api, admin):
    return await invited_user(api, admin, "imgowner", PASSWORD)


def unique_puzzle() -> dict:
    marker = uuid.uuid4().hex[:6]
    return {"brand": f"Brand {marker}", "title": f"Title {marker}", "piece_count": 500}


async def _own_entry(api, tokens):
    """A fresh unverified catalog entry contributed by this user's workspace."""
    item = await add_item(api, tokens, puzzle=unique_puzzle())
    return item["puzzle"]["id"]


async def test_contributor_uploads_and_media_serves_publicly(api, owner):
    puzzle_id = await _own_entry(api, owner["tokens"])

    response = await _upload(api, owner["tokens"], puzzle_id, png_bytes())
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["image_url"] == f"/api/v1/media/catalog/{puzzle_id}"
    assert body["verified"] is False  # an image never verifies an entry

    # Public media route: no bearer token at all.
    served = await api.get(body["image_url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/jpeg"
    image = Image.open(io.BytesIO(served.content))
    assert image.format == "JPEG"  # normalized, EXIF stripped
    assert image.size == (64, 48)


async def test_media_route_404_without_image(api, owner):
    puzzle_id = await _own_entry(api, owner["tokens"])
    response = await api.get(f"/api/v1/media/catalog/{puzzle_id}")
    assert response.status_code == 404


async def test_superuser_can_upload_to_verified_entry(api, admin, owner):
    barcode = f"4{uuid.uuid4().hex[:12]}"
    item = await add_item(
        api,
        owner["tokens"],
        puzzle={"brand": "Brand V", "title": "Title V", "piece_count": 750, "barcode": barcode},
    )
    puzzle_id = item["puzzle"]["id"]
    confirmed = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle_id}/confirm", headers=bearer(admin["tokens"])
    )
    assert confirmed.status_code == 200

    response = await _upload(api, admin["tokens"], puzzle_id, png_bytes())
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["verified"] is True  # stays verified, provenance untouched
    assert body["verified_by_user_id"] == admin["user"]["id"]

    # A regular user (even the owner) cannot replace it anymore.
    denied = await _upload(api, owner["tokens"], puzzle_id, png_bytes())
    assert denied.status_code == 409


async def test_stranger_cannot_upload_to_unverified_entry(api, admin, owner):
    puzzle_id = await _own_entry(api, owner["tokens"])
    stranger = await invited_user(api, admin, "imgstranger", PASSWORD)
    response = await _upload(api, stranger["tokens"], puzzle_id, png_bytes())
    assert response.status_code == 403
    assert "contributing workspace" in response.json()["detail"]


async def test_reupload_replaces_the_image(api, owner):
    puzzle_id = await _own_entry(api, owner["tokens"])
    first = await _upload(api, owner["tokens"], puzzle_id, png_bytes(color=(255, 0, 0)))
    assert first.status_code == 200
    second = await _upload(api, owner["tokens"], puzzle_id, png_bytes(color=(0, 0, 255)))
    assert second.status_code == 200

    served = await api.get(f"/api/v1/media/catalog/{puzzle_id}")
    image = Image.open(io.BytesIO(served.content))
    red, _green, blue = image.getpixel((8, 8))
    assert blue > 200 and red < 50  # the latest upload wins (JPEG q90 shifts values a little)


async def test_upload_rejects_junk_and_oversize(api, owner):
    puzzle_id = await _own_entry(api, owner["tokens"])

    junk = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle_id}/image",
        headers=bearer(owner["tokens"]),
        files={"file": ("box.txt", b"not an image at all", "text/plain")},
    )
    assert junk.status_code == 422

    data = noisy_png_bytes()
    assert len(data) > 2048  # conftest caps MEDIA_MAX_UPLOAD_BYTES at 2048
    oversize = await _upload(api, owner["tokens"], puzzle_id, data)
    assert oversize.status_code == 413


async def test_upload_missing_puzzle_is_404(api, owner):
    response = await _upload(api, owner["tokens"], uuid.uuid4(), png_bytes())
    assert response.status_code == 404


# ---- v0.10.2: lazy mirroring of external image URLs ----


async def _external_entry(api, tokens, image_url="https://cdn.example.com/box.jpg") -> str:
    """A fresh catalog entry whose image_url points at a store CDN."""
    item = await add_item(api, tokens, puzzle={**unique_puzzle(), "image_url": image_url})
    return item["puzzle"]["id"]


def _patch_fetch(monkeypatch, fetched):
    """Pin the mirror's fetch to the transport seam; no real CDN is touched."""
    from app.modules.url_ingest import service as url_ingest_service

    async def fake_fetch(raw_url, **kwargs):
        if isinstance(fetched, Exception):
            raise fetched
        return fetched

    monkeypatch.setattr(url_ingest_service, "fetch_image", fake_fetch)


async def _mirror(api, tokens, puzzle_id):
    return await api.post(
        f"/api/v1/catalog/puzzles/{puzzle_id}/mirror-image", headers=bearer(tokens)
    )


async def test_mirror_swaps_external_url_to_local_media(api, owner, monkeypatch):
    puzzle_id = await _external_entry(api, owner["tokens"])
    _patch_fetch(monkeypatch, (png_bytes(color=(10, 200, 90)), "image/png"))

    response = await _mirror(api, owner["tokens"], puzzle_id)
    assert response.status_code == 200, response.text
    assert response.json()["image_url"] == f"/api/v1/media/catalog/{puzzle_id}"

    served = await api.get(response.json()["image_url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "image/jpeg"

    # Second mirror: nothing external left, so it is a plain 409.
    assert (await _mirror(api, owner["tokens"], puzzle_id)).status_code == 409


async def test_mirror_without_external_url_conflicts(api, owner, monkeypatch):
    _patch_fetch(monkeypatch, (png_bytes(), "image/png"))  # would succeed if called
    puzzle_id = await _own_entry(api, owner["tokens"])
    response = await _mirror(api, owner["tokens"], puzzle_id)
    assert response.status_code == 409


async def test_mirror_is_infrastructure_any_user_may_trigger(api, admin, owner, monkeypatch):
    """Verified entries are locked for corrections, but mirroring only
    rehosts the bytes image_url already points at — any authenticated user
    may heal a blocked image, exactly like the frontend does on view."""
    puzzle_id = await _external_entry(api, owner["tokens"])
    confirmed = await api.post(
        f"/api/v1/catalog/puzzles/{puzzle_id}/confirm", headers=bearer(admin["tokens"])
    )
    assert confirmed.status_code == 200

    viewer = await invited_user(api, admin, "mirrorviewer", PASSWORD)
    _patch_fetch(monkeypatch, (png_bytes(), "image/png"))
    response = await _mirror(api, viewer["tokens"], puzzle_id)
    assert response.status_code == 200, response.text
    assert response.json()["image_url"] == f"/api/v1/media/catalog/{puzzle_id}"


async def test_mirror_requires_auth(api, owner, monkeypatch):
    puzzle_id = await _external_entry(api, owner["tokens"])
    _patch_fetch(monkeypatch, (png_bytes(), "image/png"))
    response = await api.post(f"/api/v1/catalog/puzzles/{puzzle_id}/mirror-image")
    assert response.status_code == 401


async def test_mirror_missing_puzzle_is_404(api, owner, monkeypatch):
    _patch_fetch(monkeypatch, (png_bytes(), "image/png"))
    response = await _mirror(api, owner["tokens"], uuid.uuid4())
    assert response.status_code == 404


async def test_mirror_maps_fetch_and_decode_failures(api, owner, monkeypatch):
    puzzle_id = await _external_entry(api, owner["tokens"])

    _patch_fetch(monkeypatch, None)  # CDN down, 404, or blocked: nothing came back
    unavailable = await _mirror(api, owner["tokens"], puzzle_id)
    assert unavailable.status_code == 422
    assert "fetched" in unavailable.json()["detail"]

    _patch_fetch(monkeypatch, (b"clearly not an image", "application/octet-stream"))
    undecodable = await _mirror(api, owner["tokens"], puzzle_id)
    assert undecodable.status_code == 422
    assert "decodable" in undecodable.json()["detail"]

    _patch_fetch(monkeypatch, (noisy_png_bytes(), "image/png"))
    oversize = await _mirror(api, owner["tokens"], puzzle_id)
    assert oversize.status_code == 413

    # Nothing was stored and image_url was never moved: the media route is
    # still empty and a working fetch still finds an external URL to mirror.
    assert (await api.get(f"/api/v1/media/catalog/{puzzle_id}")).status_code == 404
    _patch_fetch(monkeypatch, (png_bytes(), "image/png"))
    assert (await _mirror(api, owner["tokens"], puzzle_id)).status_code == 200
