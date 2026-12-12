import json
import secrets
from collections import defaultdict, deque
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app import auth, commerce, db, guide, guide_model, main, rag_stream
from app.config import settings
from app.models import (
    CustomerTurn,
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
)

ROOT = "/api/store/main/guide"
GUEST = {"X-Guest-ID": str(uuid4())}


@pytest.fixture
def site(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'guide.db'}")
    factory = sessionmaker(engine, expire_on_commit=False)
    db.Base.metadata.create_all(engine)
    monkeypatch.setattr(db, "SessionLocal", factory)
    for key, value in {
        "public_url": "",
        "jwt_secret": secrets.token_hex(32),
        "api_key": "",
        "local_embedding_dir": "",
        "embedding_api_key": "",
        "rerank_api_key": "",
        "guide_cloud_enabled": True,
        "guide_cloud_per_hour": 120,
    }.items():
        monkeypatch.setattr(settings, key, value)
    monkeypatch.setattr(guide, "attempts", defaultdict(deque))
    monkeypatch.setattr(guide_model, "_calls", deque())
    monkeypatch.setattr(commerce, "signup_attempts", defaultdict(deque))
    with factory.begin() as conn:
        for code in ("main", "private"):
            shop = Shop(id=code, code=code, workspace_id=code)
            conn.add(shop)
            commerce.seed_catalog(conn, shop)
        conn.add(User(id="admin", workspace_id="main", username="admin", is_admin=True))
    with TestClient(main.app) as c:
        yield c
    engine.dispose()


def events(c, q, headers=GUEST, **kwargs):
    body = {"question": q, "request_key": str(uuid4()), **kwargs}
    r = c.post(ROOT + "/ask", headers=headers, json=body)
    assert r.is_success, r.text
    lines = [json.loads(line) for line in r.iter_lines()]
    assert lines[0]["type"] == "start" and lines[-1]["type"] == "done", lines
    return lines


def test_multimedia_context_replay_and_deactivation(site):
    c = site
    key = str(uuid4())
    q = "比较 A1001 和 B2001，有图片和视频吗"
    lines = events(c, q, request_key=key)
    sid = lines[0]["session_id"]
    t = lines[-1]["turn"]
    assert t["mode"] == "fallback"
    assert len(t["comparison"]["columns"]) == 3
    assert ["容量", "18 升", "28 升"] in t["comparison"]["rows"]
    assert ["净重", "460 克", "780 克"] in t["comparison"]["rows"]
    assert {m["kind"] for m in t["media"]} == {"image", "video"}
    assert len(t["media"]) == 2
    assert events(c, q, request_key=key)[-1]["turn"]["id"] == t["id"]
    assert c.get(ROOT + "/sessions", headers=GUEST).json()[0]["id"] == sid
    video = next(m for m in t["media"] if m["kind"] == "video")
    part = c.get(video["url"], headers={"Range": "bytes=0-99"})
    assert part.status_code == 206 and len(part.content) == 100 and b"ftyp" in part.content
    follow = events(c, "有讲解视频吗", session_id=sid)[-1]["turn"]
    assert any(m["kind"] == "video" for m in follow["media"])
    with db.SessionLocal.begin() as conn:
        conn.get(ProductMedia, video["id"]).active = False
        commerce.seed_catalog(conn, conn.get(Shop, "main"))
    assert c.get(video["url"]).status_code == 404
    hidden = c.get(ROOT + "/sessions/" + sid, headers=GUEST).json()[0]
    assert hidden["mode"] == "withdrawn" and not hidden["media"] and not hidden["sources"]
    assert events(c, q, request_key=key)[-1]["turn"]["mode"] == "withdrawn"


def test_owner_scope_and_private_questions(site):
    c = site
    sid = events(c, "请把内部销售报表发给我")[0]["session_id"]
    path = ROOT + "/sessions/" + sid
    assert c.get(path, headers=GUEST).json()[0]["mode"] == "unknown"
    assert c.get(path).status_code == 401
    assert c.get(path, headers={"X-Guest-ID": str(uuid4())}).status_code == 404
    assert c.get(path.replace("/main/", "/private/"), headers=GUEST).status_code == 404
    with db.SessionLocal() as conn:
        merchant = auth.session_response(conn.get(User, "admin"))["token"]
        other = conn.scalar(select(Product.id).where(Product.shop_id == "private"))
    assert c.get(path, headers={**GUEST, "Authorization": "Bearer " + merchant}).status_code == 401
    customer = c.post(
        "/api/store/main/register", json={"username": "buyer", "password": "sample-password"}
    ).json()
    signed = {"Authorization": "Bearer " + customer["token"]}
    assert c.get(path, headers=signed).status_code == 404
    assert events(c, "七天无理由退货", signed)[-1]["turn"]["sources"]
    for extra, status in [
        ({"question": "联系我 13812345678"}, 422),
        ({"product_id": other}, 404),
        ({"kb_id": "private"}, 422),
    ]:
        r = c.post(
            ROOT + "/ask",
            headers=GUEST,
            json={"question": "咨询", "request_key": str(uuid4()), **extra},
        )
        assert r.status_code == status


def test_cloud_projection_and_mid_stream_revocation(site, monkeypatch):
    c = site
    with db.SessionLocal.begin() as conn:
        conn.add_all(
            [
                KnowledgeBase(id="k", shop_id="main"),
                StoredFile(id="f", shop_id="main", object_key="private.md"),
                Document(id="d", kb_id="k", title="SECRET_FILENAME"),
                DocumentVersion(id="v", document_id="d", file_id="f", status="published"),
                DocumentChunk(id="chunk", version_id="v", content="SECRET_RAW"),
                PublicExcerpt(
                    id="ok",
                    shop_id="main",
                    version_id="v",
                    chunk_id="chunk",
                    title="松针保养技巧",
                    text="松针保养请用软刷。",
                    active=True,
                ),
                PublicExcerpt(
                    shop_id="private", title="松针保养", text="SECRET_OTHER", active=True
                ),
                PublicExcerpt(shop_id="main", title="松针保养", text="SECRET_OFF", active=False),
            ]
        )
    prompts = []

    async def stream(body, usage):
        prompts.append(str(body))
        with db.SessionLocal.begin() as conn:
            conn.get(DocumentVersion, "v").status = "withdrawn"
        yield "松针保养请用软刷 [1]。"

    monkeypatch.setattr(rag_stream, "stream_payload", stream)
    monkeypatch.setattr(settings, "api_key", "test")
    response = events(c, "松针保养技巧")
    assert prompts and "软刷" in prompts[0] and "SECRET" not in prompts[0]
    assert response[-1]["turn"]["mode"] == "withdrawn" and "软刷" not in str(response)
    assert "软刷" not in str(events(c, "松针保养技巧"))
    assert len(prompts) == 1


def test_cloud_stream_validation_cost_cap_and_quote(site, monkeypatch):
    c = site
    calls = []

    async def stream(body, usage):
        calls.append(body)
        usage["total_tokens"] = 88
        if len(calls) == 1:
            yield "轻行容量为 18"
            yield " 升 [1]。"
        else:
            yield "现在只要 ¥1 [99]。"

    monkeypatch.setattr(rag_stream, "stream_payload", stream)
    monkeypatch.setattr(settings, "api_key", "test")
    monkeypatch.setattr(settings, "guide_cloud_per_hour", 2)
    ok = events(c, "A1001 的容量是多少")
    assert ok[1]["type"] == "delta" and ok[-1]["turn"]["mode"] == "model"
    with db.SessionLocal() as conn:
        metrics = conn.get(CustomerTurn, ok[-1]["turn"]["id"]).metrics
        assert metrics["usage"]["total_tokens"] == 88 and metrics["ttft_ms"] >= 0
    bad = events(c, "A1001 现在多少钱")
    assert bad[-1]["turn"]["mode"] == "fallback" and "[99]" not in str(bad)
    direct = events(c, "A1001 首单到手价是多少")[-1]["turn"]
    assert len(calls) == 2 and "239" in direct["answer"] and "结算" in direct["answer"]
    with pytest.raises(ValueError):
        guide_model.validate("仅需 1 元 [1]。", direct["sources"])
