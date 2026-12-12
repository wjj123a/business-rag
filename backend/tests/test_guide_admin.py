"""Verify the publication boundary independently of retrieval ranking or LLM availability."""

import io
import secrets
from datetime import timedelta

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app import auth, db
from app import guide_admin as guide
from app.config import settings
from app.models import (
    Document,
    DocumentChunk,
    DocumentVersion,
    KnowledgeBase,
    Product,
    ProductMedia,
    PublicExcerpt,
    Shop,
    StoredFile,
    User,
    utcnow,
)

BASE = "/api/merchant/s/guide"


@pytest.fixture
def site(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "jwt_secret", secrets.token_hex(32))
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}")
    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(db, "SessionLocal", factory)
    db.Base.metadata.create_all(engine)
    with factory.begin() as session:
        for sid in ("s", "other"):
            session.add(Shop(id=sid, workspace_id=sid, code=sid))
            session.add(
                Product(
                    id=sid,
                    shop_id=sid,
                    code="A1001",
                    name="包",
                    category="户外背包",
                    description="测试",
                    image="/01.webp",
                    active=True,
                )
            )
            session.add(KnowledgeBase(id=sid, shop_id=sid, name="库"))
        admin = User(id="a", username="admin", workspace_id="s", is_admin=True)
        member = User(id="b", username="member", workspace_id="s")
        session.add_all([admin, member])
        session.add(KnowledgeBase(id="ops", shop_id="s", name="经营报表", kind="operations"))
        for vid in ("valid", "withdrawn", "sheet", "future", "expired", "foreign", "ops"):
            sid = "other" if vid == "foreign" else "s"
            ext = ".xlsx" if vid == "sheet" else ".md"
            session.add(StoredFile(id=vid, shop_id=sid, object_key=vid + ext, sha256=vid))
            session.add(
                Document(id=vid, kb_id="ops" if vid == "ops" else sid, title="内部" + vid + ext)
            )
            version = DocumentVersion(
                id=vid, document_id=vid, file_id=vid, version_no=1, status="published"
            )
            if vid == "future":
                version.valid_from = utcnow() + timedelta(days=1)
            if vid == "expired":
                version.valid_to = utcnow() - timedelta(days=1)
            if vid == "withdrawn":
                version.status = "withdrawn"
            session.add(version)
            session.add(
                DocumentChunk(id="c" + vid, version_id=vid, content="内部原文", locator="第 1 行")
            )

    def headers(user):
        return {"Authorization": "Bearer " + auth.session_response(user)["token"]}

    app = FastAPI()
    app.include_router(guide.router, prefix="/api")
    try:
        with TestClient(app) as c:
            yield c, factory, headers(admin), headers(member)
    finally:
        engine.dispose()


def test_review_requires_shop_admin_eligible_source_and_explicit_approval(site):
    c, factory, admin, member = site
    assert c.get(BASE).status_code == 401
    assert c.get(BASE, headers=member).status_code == 403
    assert c.get("/api/merchant/other/guide", headers=admin).status_code == 403
    overview = c.get(BASE, headers=admin).json()
    assert [v["id"] for v in overview["versions"]] == ["valid"]
    assert (
        c.get(BASE + "/versions/valid/chunks", headers=admin).json()["items"][0]["text"]
        == "内部原文"
    )
    body = {
        "title": "能防雨吗",
        "text": "可防轻微泼溅。",
        "product_id": "s",
        "chunk_id": "cvalid",
        "reviewed": True,
    }
    path = BASE + "/excerpts"
    for vid in ("withdrawn", "sheet", "future", "expired", "foreign", "ops"):
        assert c.get(BASE + "/versions/" + vid + "/chunks", headers=admin).status_code == 404
        assert c.post(path, headers=admin, json={**body, "chunk_id": "c" + vid}).status_code == 404
    assert c.post(path, headers=admin, json={**body, "reviewed": False}).status_code == 422
    assert c.post(path, headers=admin, json={**body, "product_id": "other"}).status_code == 404
    assert c.post(path, headers=member, json=body).status_code == 403
    published = c.post(path, headers=admin, json=body)
    assert published.status_code == 201
    item = path + "/" + published.json()["id"]
    with factory.begin() as session:
        e = session.scalars(select(PublicExcerpt)).one()
        assert e.version_id == "valid" and e.chunk_id == "cvalid" and e.reviewer_id == "a"
        assert e.text == body["text"] and e.title == body["title"] and e.active
        session.get(DocumentVersion, "valid").status = "withdrawn"
    assert c.patch(item, headers=admin, json={"active": False}).status_code == 200
    assert c.patch(item, headers=admin, json={"active": True}).status_code == 409
    assert (
        c.post(path, headers=admin, json={**body, "product_id": None, "chunk_id": None}).status_code
        == 201
    )


def test_upload_is_private_until_published_and_rechecked_for_every_read(site):
    c, factory, admin, member = site
    path = BASE + "/media"

    def upload(name, raw, product="s"):
        return c.post(
            path,
            headers=admin,
            data={"product_id": product, "caption": "素材"},
            files={"file": (name, raw)},
        )

    assert upload("x.png", b"<script>alert(1)</script>").status_code == 422
    assert upload("x.svg", b"<svg/>").status_code == 415
    assert upload("x.mp4", b"\0\0\0\x10ftypisom0000").status_code == 422
    buf = io.BytesIO()
    Image.new("RGB", (3, 3)).save(buf, format="PNG")
    raw = buf.getvalue() + b"private trailer"
    assert upload("x.png", raw, "other").status_code == 404
    assert upload("wrong.jpg", raw).status_code == 422
    result = upload("../../sample.png", raw)
    assert result.status_code == 201
    mid = result.json()["id"]
    public = "/api/store/s/media/" + mid
    edit = path + "/" + mid
    assert c.get(public).status_code == 404
    assert c.get(edit + "/preview", headers=member).status_code == 403
    preview = c.get(edit + "/preview", headers=admin)
    assert preview.status_code == 200 and b"private trailer" not in preview.content
    assert c.patch(edit, headers=member, json={"active": True}).status_code == 403
    assert c.patch(edit, headers=admin, json={"active": True}).status_code == 200
    shown = c.get(public)
    assert shown.status_code == 200 and shown.headers["content-type"] == "image/png"
    assert (
        "no-store" in shown.headers["cache-control"]
        and shown.headers["x-content-type-options"] == "nosniff"
    )
    assert c.get("/api/store/other/media/" + mid).status_code == 404
    with factory.begin() as session:
        session.get(Product, "s").active = False
    assert c.get(public).status_code == 404
    with factory.begin() as session:
        session.get(Product, "s").active = True
    assert c.patch(edit, headers=admin, json={"active": False}).status_code == 200
    assert c.get(public).status_code == 404


def test_real_mp4_range_and_invalid_media_path(site):
    c, factory, admin, _ = site
    raw = (guide.BUILTINS / "packs.mp4").read_bytes()
    result = c.post(
        BASE + "/media",
        headers=admin,
        data={"product_id": "s", "caption": "背包视频"},
        files={"file": ("clip.mp4", raw)},
    )
    assert result.status_code == 201
    mid = result.json()["id"]
    assert c.patch(BASE + "/media/" + mid, headers=admin, json={"active": True}).status_code == 200
    path = "/api/store/s/media/" + mid
    part = c.get(path, headers={"Range": "bytes=4-19"})
    assert part.status_code == 206 and part.content == raw[4:20]
    assert part.headers["content-type"] == "video/mp4"
    with factory.begin() as session:
        session.get(ProductMedia, mid).object_key = "builtin/../packs.mp4"
    assert c.get(path).status_code == 404
