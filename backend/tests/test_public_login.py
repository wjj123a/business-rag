"""Public password login and account permissions, using only in-process ASGI clients."""

import secrets
from collections import defaultdict, deque

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from starlette.websockets import WebSocketDisconnect

from app import auth, bootstrap, db, main, rag
from app.config import settings

PUBLIC = "https://shop.example.com"
CHAT = "wss://shop.example.com/api/chat"


def browser():
    return TestClient(
        main.app,
        base_url=PUBLIC,
        headers={"X-Business-Public": "1"},
        client=("203.0.113.10", 12345),
    )


def login(client, account):
    response = client.post("/api/login", json=account)
    response.raise_for_status()
    return {"Authorization": "Bearer " + response.json()["token"]}


@pytest.fixture
def clients(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'login.db'}")
    factory = sessionmaker(engine, expire_on_commit=False)
    for module in (db, main):
        monkeypatch.setattr(module, "engine", engine)
    for module in (db, bootstrap, rag):
        monkeypatch.setattr(module, "SessionLocal", factory)
    monkeypatch.setattr(settings, "public_url", PUBLIC)
    monkeypatch.setattr(settings, "jwt_secret", secrets.token_hex(32))
    monkeypatch.setattr(settings, "api_key", "")
    monkeypatch.setattr(settings, "es_url", "")
    monkeypatch.setattr(auth, "attempts", defaultdict(deque))
    account = {"username": "admin", "password": secrets.token_urlsafe(24)}
    monkeypatch.setenv("INITIAL_ADMIN_PASSWORD", account["password"])
    db.Base.metadata.create_all(engine)
    try:
        bootstrap.bootstrap()
        with (
            TestClient(
                main.app, base_url="http://127.0.0.1:8000", client=("127.0.0.1", 12345)
            ) as local,
            browser() as public,
        ):
            yield local, public, account
    finally:
        engine.dispose()


def test_fresh_browser_login_and_chat(clients):
    local, public, account = clients
    assert not public.cookies
    assert public.get("/api/kbs").status_code == 401
    assert public.get("/api/device").status_code == 404
    signed_in = login(public, account)
    kb = public.post("/api/kbs", headers=signed_in, json={"name": "test"}).json()
    assert public.get("/api/kbs", headers=signed_in).json()[0]["id"] == kb["id"]
    assert public.get("/api/documents", params={"kb_id": kb["id"]}).status_code == 401
    assert local.get("/api/me", headers=login(local, account)).is_success
    with browser() as another:
        assert another.get("/api/me", headers=login(another, account)).is_success

    with public.websocket_connect(CHAT, headers={"Origin": PUBLIC}) as ws:
        ws.send_json(
            {
                "token": signed_in["Authorization"].split()[1],
                "kb_id": kb["id"],
                "question": "test",
                "request_key": "direct-login",
            }
        )
        assert ws.receive_json()["type"] == "START"
        assert ws.receive_json()["type"] == "TOKEN"
        assert ws.receive_json()["type"] == "DONE"


def test_password_and_membership_required(clients):
    _, public, account = clients
    assert public.post("/api/login", json={**account, "password": "wrong"}).status_code == 401
    admin = login(public, account)
    kb = public.post("/api/kbs", headers=admin, json={"name": "private"}).json()
    reader = {"username": "reader", "password": secrets.token_urlsafe(24)}
    assert public.post("/api/users", headers=admin, json=reader).is_success
    ordinary = login(public, reader)
    assert (
        public.get("/api/documents", params={"kb_id": kb["id"]}, headers=ordinary).status_code
        == 403
    )
    with public.websocket_connect(CHAT, headers={"Origin": PUBLIC}) as ws:
        ws.send_json(
            {"token": "invalid", "kb_id": kb["id"], "question": "test", "request_key": "no-access"}
        )
        assert ws.receive_json()["type"] == "ERROR"


def test_public_transport_and_origin_checks(clients):
    _, public, _ = clients
    assert public.get("http://shop.example.com/api/health").status_code == 403
    assert public.get("https://other.example/api/health").status_code == 403
    with (
        pytest.raises(WebSocketDisconnect) as closed,
        public.websocket_connect(CHAT, headers={"Origin": "https://other.example"}),
    ):
        pytest.fail("Cross-origin chat connection was accepted")
    assert closed.value.code == 4403
