"""Public registration and workspace boundaries through the real HTTP and chat routes."""

import secrets
from collections import defaultdict, deque
from hashlib import sha256

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, select
from sqlalchemy.orm import sessionmaker

from app import auth, bootstrap, db, ingest, main, rag
from app.config import settings
from app.models import Shop, User

ORIGIN = "https://shop.example"


@pytest.fixture
def client(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'registration.db'}")

    @event.listens_for(engine, "connect")
    def enforce_keys(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")

    factory = sessionmaker(engine, expire_on_commit=False)
    for module in (db, main):
        monkeypatch.setattr(module, "engine", engine)
    for module in (db, bootstrap, rag):
        monkeypatch.setattr(module, "SessionLocal", factory)
    for key in (
        "api_key",
        "embedding_api_key",
        "local_embedding_dir",
        "rerank_url",
        "kafka_bootstrap",
        "redis_url",
        "s3_endpoint",
        "es_url",
    ):
        monkeypatch.setattr(settings, key, "")
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(settings, "public_url", ORIGIN)
    monkeypatch.setattr(settings, "jwt_secret", secrets.token_hex(32))
    monkeypatch.setattr(auth, "attempts", defaultdict(deque))
    monkeypatch.setattr(auth, "registration_attempts", defaultdict(deque))
    monkeypatch.setenv("INITIAL_ADMIN_PASSWORD", "legacy-test-password")
    db.Base.metadata.create_all(engine)
    try:
        bootstrap.bootstrap()
        with TestClient(main.app, base_url=ORIGIN, headers={"X-Business-Public": "1"}) as c:
            yield c
    finally:
        engine.dispose()


def headers(response):
    response.raise_for_status()
    return {"Authorization": "Bearer " + response.json()["token"]}


def register(client, username):
    account = {"username": username, "password": secrets.token_urlsafe(20)}
    response = client.post("/api/register", json=account)
    assert response.status_code == 201, response.text
    user = response.json()["user"]
    assert user["username"] == username and user["is_admin"] is True
    owner = headers(response)
    assert client.get("/api/me", headers=owner).json() == user
    login = client.post("/api/login", json=account)
    assert login.json()["user"] == user
    return owner


def documents(client, owner, kb):
    result = client.get("/api/documents", params={"kb_id": kb}, headers=owner)
    result.raise_for_status()
    return result.json()


def test_public_registration_validation_and_throttling(client):
    account = {"username": "新店主", "password": secrets.token_urlsafe(20)}
    assert client.post("/api/register", json={**account, "password": "short"}).status_code == 422
    assert client.post("/api/register", json={**account, "username": "a b"}).status_code == 422
    assert client.post("/api/register", json={**account, "workspace_id": None}).status_code == 422
    register(client, account["username"])
    for _ in range(4):
        assert client.post("/api/register", json=account).status_code == 409
    assert client.post("/api/register", json={**account, "username": "next"}).status_code == 429
    assert client.post("/api/login", json=account).status_code == 401
    with db.SessionLocal() as session:
        assert len(session.scalars(select(Shop)).all()) == 2


def test_failed_initialization_does_not_reserve_username(client, monkeypatch):
    def broken_samples():
        yield "first.md", b"first"
        raise OSError("synthetic storage failure")

    account = {"username": "retry-owner", "password": secrets.token_urlsafe(20)}
    with monkeypatch.context() as patch:
        patch.setattr(bootstrap, "samples", broken_samples)
        failure = client.post("/api/register", json=account)
        assert failure.status_code == 503 and "synthetic" not in failure.text
    assert client.post("/api/login", json=account).status_code == 401
    owner = headers(client.post("/api/register", json=account))
    (demo,) = client.get("/api/kbs", headers=owner).json()
    assert len(documents(client, owner, demo["id"])) == 5


def test_existing_accounts_and_new_members_stay_in_their_own_workspace(client):
    legacy = headers(
        client.post(
            "/api/login",
            json={
                "username": "admin",
                "password": "legacy-test-password",
            },
        )
    )
    private = client.post("/api/kbs", headers=legacy, json={"name": "原店内部资料"}).json()
    owner = register(client, "new-owner")
    (demo,) = client.get("/api/kbs", headers=owner).json()
    assert demo["role"] == "admin" and demo["shop_id"] != private["shop_id"]
    assert client.get("/api/kbs", headers=legacy).json() == [private]
    assert client.get(
        "/api/documents", headers=owner, params={"kb_id": private["id"]}
    ).status_code in (403, 404)
    assert client.get(
        "/api/documents", headers=legacy, params={"kb_id": demo["id"]}
    ).status_code in (403, 404)
    new_kb = client.post("/api/kbs", headers=owner, json={"name": "自己的新库"}).json()
    assert new_kb["shop_id"] == demo["shop_id"]
    assert client.post(
        "/api/kbs",
        headers=owner,
        json={
            "name": "其他店铺",
            "shop_id": private["shop_id"],
        },
    ).status_code in (403, 404, 422)

    account = {"username": "staff", "password": secrets.token_urlsafe(20)}
    staff = client.post("/api/users", headers=owner, json=account).json()
    assert staff["is_admin"] is False
    reader = headers(client.post("/api/login", json=account))
    assert client.get("/api/users", headers=reader).status_code == 403
    assert client.get("/api/kbs", headers=reader).json() == []
    assert [u["username"] for u in client.get("/api/users", headers=legacy).json()] == ["admin"]
    assert {u["username"] for u in client.get("/api/users", headers=owner).json()} == {
        "staff",
        "new-owner",
    }
    with db.SessionLocal() as session:
        workspace = session.get(User, staff["id"]).workspace_id
        assert workspace and workspace == session.get(Shop, demo["shop_id"]).workspace_id
        assert session.get(Shop, private["shop_id"]).workspace_id is None
    grant = {"user_id": staff["id"], "role": "viewer"}
    own_members = f"/api/kbs/{demo['id']}/members"
    foreign_members = f"/api/kbs/{private['id']}/members"
    assert client.put(own_members, headers=owner, json=grant).is_success
    assert client.get("/api/kbs", headers=reader).json()[0]["id"] == demo["id"]
    assert client.get(foreign_members, headers=owner).status_code in (403, 404)
    assert client.put(foreign_members, headers=legacy, json=grant).status_code in (403, 404, 422)
    assert client.delete(own_members + "/" + staff["id"], headers=legacy).status_code in (403, 404)
    assert client.get("/api/kbs", headers=reader).json()[0]["role"] == "viewer"
    assert client.delete(own_members + "/" + staff["id"], headers=owner).is_success
    assert client.get("/api/kbs", headers=reader).json() == []


def test_only_builtin_documents_are_seeded_and_chat_is_private(client):
    alice = register(client, "alice")
    a = client.get("/api/kbs", headers=alice).json()[0]["id"]
    raw = b"private notes"
    upload = {
        "kb_id": a,
        "filename": "internal.txt",
        "size": len(raw),
        "sha256": sha256(raw).hexdigest(),
    }
    uid = client.post("/api/uploads", headers=alice, json=upload).json()["id"]
    path = f"/api/uploads/{uid}"
    assert client.put(path + "/parts/1", headers=alice, content=raw).is_success
    assert client.post(path + "/complete", headers=alice).is_success

    bob = register(client, "bob")
    b = client.get("/api/kbs", headers=bob).json()[0]["id"]
    assert a != b
    for _ in range(30):
        if not ingest.worker_once():
            break
    alice_docs, bob_docs = documents(client, alice, a), documents(client, bob, b)
    assert len(alice_docs) == 6 and len(bob_docs) == 5
    assert {d["title"] for d in bob_docs} == {name for name, _ in bootstrap.samples()}
    assert all(d["status"] == "published" for d in bob_docs)
    assert next(d for d in alice_docs if d["title"] == "internal.txt")["status"] == "ready"
    assert {d["version_id"] for d in alice_docs}.isdisjoint(d["version_id"] for d in bob_docs)
    version = "/api/versions/" + bob_docs[0]["version_id"]
    assert client.get(version + "/file", headers=bob).is_success
    assert client.get(version + "/file", headers=alice).status_code in (403, 404)
    assert client.post(version + "/withdraw", headers=alice).status_code in (403, 404)
    assert client.post("/api/uploads", headers=bob, json=upload).status_code in (403, 404)
    question = {"kb_id": b, "question": "2026 年第一季度华东销售额是多少？"}
    assert client.post("/api/search", headers=alice, json=question).status_code in (403, 404)
    for owner in (alice, bob):
        with client.websocket_connect(
            "wss://shop.example/api/chat", headers={"Origin": ORIGIN}
        ) as ws:
            ws.send_json(
                {**question, "token": owner["Authorization"].split()[1], "request_key": "report"}
            )
            first = ws.receive_json()
            if owner == alice:
                assert first["type"] == "ERROR"
                continue
            assert first["type"] == "START"
            assert ws.receive_json()["type"] == "TOKEN"
            final = ws.receive_json()
            assert final["type"] == "DONE" and "300,000" in final["content"]
            history = f"/api/sessions/{first['session_id']}/messages"
            assert client.get(history, headers=alice).status_code in (403, 404)
    assert client.get("/api/sessions", headers=alice).json() == []
