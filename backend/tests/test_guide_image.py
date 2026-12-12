"""Offline screenshot OCR is an isolated draft helper, never an input to an Agent run."""

import io
from collections import defaultdict, deque
from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image

from app import commerce, db
from app import guide_image as image

URL = "/api/store/branch/guide/image"


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(image, "attempts", defaultdict(deque))
    monkeypatch.setattr(image, "_engine", lambda: lambda img: SimpleNamespace(txts=["轻行", "18L"]))
    app = FastAPI()
    app.include_router(image.router, prefix="/api")
    app.dependency_overrides[commerce.public_shop] = lambda: SimpleNamespace(id="test-shop")
    app.dependency_overrides[db.get_db] = lambda: SimpleNamespace(rollback=lambda: None)
    with TestClient(app) as visitor:
        yield visitor


def sample(fmt="PNG", animated=False):
    data = io.BytesIO()
    frame = Image.new("RGB", (80, 32), "white")
    if animated:
        second = Image.new("RGB", frame.size, "black")
        frame.save(data, fmt, save_all=True, append_images=[second])
    else:
        frame.save(data, fmt)
    return data.getvalue()


def upload(client, body, typ="image/png"):
    return client.post(URL, content=body, headers={"X-Guest-ID": str(uuid4()), "Content-Type": typ})


@pytest.mark.parametrize("mime,fmt", list(image.FORMATS.items()))
def test_requires_current_identity_and_only_returns_reviewable_text(client, mime, fmt):
    content = sample(fmt)
    assert client.post(URL, content=content, headers={"Content-Type": mime}).status_code == 401
    response = upload(client, content, mime)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert response.json() == {"text": "轻行\n18L"}


def test_rejects_unsupported_corrupt_mismatched_or_animated_input(client):
    assert upload(client, b"").status_code == 422
    assert upload(client, b"not an image").status_code == 415
    assert upload(client, sample(), "image/svg+xml").status_code == 415
    assert upload(client, sample("JPEG")).status_code == 415
    assert upload(client, sample(animated=True)).status_code == 415


def test_checks_content_length_actual_stream_and_dimensions_before_ocr(client, monkeypatch):
    content = sample()
    monkeypatch.setattr(image, "MAX_BYTES", len(content) - 1)
    assert upload(client, content).status_code == 413
    assert upload(client, iter([content[:60], content[60:]])).status_code == 413
    monkeypatch.setattr(image, "MAX_BYTES", len(content))
    monkeypatch.setattr(image, "MAX_PIXELS", 50)
    assert upload(client, content).status_code == 413


@pytest.mark.parametrize(
    "lines", [None, [], ["    "], ["电话 13800000000"], ["请查订单号 ab12cd34"], ["图" * 2001]]
)
def test_unreadable_or_private_text_never_echoed(client, monkeypatch, lines):
    monkeypatch.setattr(image, "_engine", lambda: lambda img: SimpleNamespace(txts=lines))
    response = upload(client, sample())
    assert response.status_code == 422
    assert "13800000000" not in response.text
    assert "ab12cd34" not in response.text


def test_concurrency_and_rate_limits_cannot_be_bypassed_by_rotating_guest_ids(client):
    content = sample()
    with image._inference:
        assert upload(client, content).status_code == 429
    with image._uploads, image._uploads:
        assert upload(client, content).status_code == 429
    for _ in range(4):
        assert upload(client, content).status_code == 200
    assert upload(client, content).status_code == 429


def test_service_failure_is_retryable_without_leaking_local_paths(client, monkeypatch):
    def unavailable():
        raise FileNotFoundError("/private/weights.onnx")

    with monkeypatch.context() as patch:
        patch.setattr(image, "_engine", unavailable)
        response = upload(client, sample())
        assert response.status_code == 503
        assert "/private/" not in response.text
    assert upload(client, sample()).status_code == 200
