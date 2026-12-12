"""Exercise real authentication, schema migration and membership changes offline."""

import secrets
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from app import auth, bootstrap, db, main, rag
from app.config import Settings, settings


def test_model_key_scope(monkeypatch):
    monkeypatch.setenv("API_KEY", "unrelated")
    monkeypatch.setenv("DEEPSEEK_API_KEY", "chat-only")
    monkeypatch.delenv("LLM_API_KEY", raising=False)
    monkeypatch.setenv("API_BASE", "https://api.deepseek.com")
    assert Settings(_env_file=None).api_key == "chat-only"
    monkeypatch.setenv("API_BASE", "https://example.invalid/v1")
    assert Settings(_env_file=None).api_key == ""
    monkeypatch.setenv("LLM_API_KEY", "custom")
    assert Settings(_env_file=None).api_key == "custom"


def test_upgrade_keeps_legacy_data_isolated_and_guards_downgrade(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'legacy.db'}")
    monkeypatch.setattr(db, "engine", engine)
    cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    command.upgrade(cfg, "0002")
    with engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO app_user (id, username, password_hash, is_admin, active, created_at) "
                "VALUES ('u','admin','unchanged',true,true,CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO shop (id, code, name, created_at) VALUES ('s','main','original',CURRENT_TIMESTAMP)"
            )
        )
        conn.execute(
            text(
                "INSERT INTO knowledge_base (id, shop_id, name, kind, created_at) "
                "VALUES ('kb','s','original','general',CURRENT_TIMESTAMP)"
            )
        )
    command.upgrade(cfg, "head")
    command.check(cfg)
    with sessionmaker(engine).begin() as session:
        old = session.get(auth.User, "u")
        assert old.password_hash == "unchanged" and old.workspace_id is None
        assert auth.require_kb(session, old, "kb", "admin").id == "kb"
        other = auth.User(username="new", is_admin=True, workspace_id="separate")
        session.add(other)
        assert session.scalar(auth.accessible_kbs(other)) is None
    with pytest.raises(RuntimeError, match="workspace isolation"):
        command.downgrade(cfg, "0002")
    engine.dispose()


def test_fresh_install_grant_and_revoke(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'fresh.db'}")
    factory = sessionmaker(engine, expire_on_commit=False)
    for module in (db, main):
        monkeypatch.setattr(module, "engine", engine)
    for module in (db, bootstrap, rag):
        monkeypatch.setattr(module, "SessionLocal", factory)
    monkeypatch.setattr(auth, "attempts", auth.defaultdict(auth.deque))
    monkeypatch.setattr(settings, "jwt_secret", secrets.token_hex(32))
    password = secrets.token_urlsafe(20)
    monkeypatch.setenv("INITIAL_ADMIN_PASSWORD", password)
    cfg = Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    command.upgrade(cfg, "head")
    command.check(cfg)
    bootstrap.bootstrap()
    bootstrap.bootstrap()

    with TestClient(main.app) as c:
        assert c.get("/api/health").json()["ok"]
        assert c.get("/api/kbs").status_code == 401

        def login(username):
            r = c.post("/api/login", json={"username": username, "password": password})
            r.raise_for_status()
            return {"Authorization": "Bearer " + r.json()["token"]}

        admin = login("admin")
        uid = c.post(
            "/api/users", headers=admin, json={"username": "reader", "password": password}
        ).json()["id"]
        kid = c.post("/api/kbs", headers=admin, json={"name": "商品库"}).json()["id"]
        reader = login("reader")
        assert c.get("/api/kbs", headers=reader).json() == []
        assert c.get("/api/users", headers=reader).status_code == 403
        path = f"/api/kbs/{kid}/members"
        grant = {"user_id": uid, "role": "viewer"}
        assert c.put(path, headers=admin, json=grant).is_success
        assert c.get("/api/kbs", headers=reader).json()[0]["role"] == "viewer"
        docs = "/api/documents?kb_id=" + kid
        assert c.get(docs, headers=reader).is_success
        upload = {"kb_id": kid, "filename": "商品.md", "size": 1, "sha256": "0" * 64}
        assert c.post("/api/uploads", headers=reader, json=upload).status_code == 403
        assert c.delete(path + "/" + uid, headers=admin).is_success
        assert c.get(docs, headers=reader).status_code == 403
        assert c.get("/api/kbs", headers=reader).json() == []
        with c.websocket_connect("/api/chat") as ws:
            ws.send_json(
                {
                    "kb_id": kid,
                    "token": reader["Authorization"].split()[1],
                    "question": "商品保修期",
                    "request_key": "revoked",
                }
            )
            assert ws.receive_json()["type"] == "ERROR"
    engine.dispose()
