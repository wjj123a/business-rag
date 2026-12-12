"""Registration sample lifecycle with real ingestion and isolated storage."""

from hashlib import sha256
from io import BytesIO
from pathlib import Path
from urllib.parse import unquote
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

from app import db, ingest, ingest_storage, ingest_worker, rag
from app.auth import current_user
from app.bootstrap import samples
from app.config import settings
from app.models import (
    DocumentVersion,
    IngestJob,
    KnowledgeBase,
    Shop,
    StoredFile,
    User,
    utcnow,
)
from app.rag_facts import facts_answer
from app.seed import seed_samples


@pytest.fixture
def factory(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'seed.db'}")
    db.Base.metadata.create_all(engine)
    sessions = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(db, "SessionLocal", sessions)
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    for key in (
        "s3_endpoint",
        "kafka_bootstrap",
        "redis_url",
        "es_url",
        "local_embedding_dir",
        "embedding_api_key",
        "rerank_api_key",
        "api_key",
    ):
        monkeypatch.setattr(settings, key, "")
    try:
        yield sessions
    finally:
        engine.dispose()


def workspace(session):
    scope = uuid4().hex
    user = User(username=scope, workspace_id=scope, is_admin=True)
    shop = Shop(name="示例店", code=scope, workspace_id=scope)
    session.add_all([user, shop])
    session.flush()
    kb = KnowledgeBase(shop_id=shop.id, name="电商示例库")
    session.add(kb)
    return user, kb


def test_seed_is_independent_idempotent_and_downloadable(factory):
    with factory() as session:
        user, kb = workspace(session)
        with seed_samples(session, kb, user):
            session.commit()
        with seed_samples(session, kb, user):
            session.commit()
        other, other_kb = workspace(session)
        with seed_samples(session, other_kb, other):
            session.commit()
        assert len(set(session.scalars(select(StoredFile.object_key)))) == 10
        assert set(session.scalars(select(DocumentVersion.status))) == {"queued"}
        assert all(session.scalars(select(IngestJob.auto_publish)))
        with pytest.raises(ValueError), seed_samples(session, kb, other):
            pytest.fail("a different workspace cannot initialize this library")
    for _ in range(20):
        assert ingest_worker.worker_once()
    assert not ingest_worker.worker_once()

    app = FastAPI()
    app.include_router(ingest.router)
    app.dependency_overrides[current_user] = lambda: user
    with TestClient(app) as client:
        docs = client.get("/documents", params={"kb_id": kb.id}).json()
        assert len(docs) == 5
        assert {d["title"] for d in docs} == {name for name, _ in samples()}
        for doc in docs:
            assert doc["status"] == "published" and doc["valid_from"]
            response = client.get(f"/versions/{doc['version_id']}/file")
            response.raise_for_status()
            assert unquote(response.headers["content-disposition"]).endswith(doc["title"])
            upload = client.post(
                "/uploads",
                json={
                    "kb_id": kb.id,
                    "filename": doc["title"],
                    "size": len(response.content),
                    "sha256": sha256(response.content).hexdigest(),
                },
            )
            assert upload.json()["version_id"] == doc["version_id"]
    with factory() as session:
        assert "300,000" in facts_answer(session, kb.id, "2026 年一季度华东销售额")["content"]


@pytest.mark.parametrize("fail_at", ["storage", "commit"])
def test_registration_rollback_removes_only_new_objects(factory, monkeypatch, fail_at):
    existing = ingest_storage.local("originals/keep")
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"keep")
    if fail_at == "storage":
        write = ingest_storage.write_part

        def fail_after_write(key, data, checksum):
            write(key, data, checksum)
            raise OSError("storage failed")

        monkeypatch.setattr(ingest_storage, "write_part", fail_after_write)
    with pytest.raises(OSError), factory() as session:
        user, kb = workspace(session)
        with seed_samples(session, kb, user):
            raise OSError("commit failed")
    assert list(existing.parent.iterdir()) == [existing]
    with factory() as session:
        for model in (User, DocumentVersion, StoredFile, IngestJob):
            assert session.scalar(select(func.count()).select_from(model)) == 0


def test_seed_index_retry_does_not_override_later_release(factory, monkeypatch):
    monkeypatch.setattr("app.bootstrap.samples", lambda: [("sample.md", b"example")])
    with factory() as session:
        user, kb = workspace(session)
        with seed_samples(session, kb, user):
            session.commit()
    assert ingest_worker.worker_once()
    with monkeypatch.context() as patch:

        def outage(*args):
            raise TimeoutError

        patch.setattr(rag, "index_version", outage)
        assert ingest_worker.worker_once()
    with factory.begin() as session:
        job = session.scalar(select(IngestJob))
        version = session.get(DocumentVersion, job.version_id)
        assert job.auto_publish and version.status == "queued" and not version.published_at
        job.next_run_at = utcnow()
        session.add(
            DocumentVersion(
                document_id=version.document_id,
                file_id=version.file_id,
                version_no=2,
                status="published",
                published_at=utcnow(),
            )
        )
    assert ingest_worker.worker_once()
    with factory() as session:
        assert session.get(DocumentVersion, version.id).status == "ready"


def test_seed_s3_original_can_be_processed_and_read(factory, monkeypatch):
    objects = {}

    class Bucket:
        def put_object(self, *, Bucket, Key, Body):
            objects[Key] = Body
            return {"ETag": "example"}

        def download_file(self, bucket, key, path):
            Path(path).write_bytes(objects[key])

        def get_object(self, *, Bucket, Key):
            return {"Body": BytesIO(objects[Key])}

    monkeypatch.setattr("app.bootstrap.samples", lambda: [("sample.md", b"example")])
    monkeypatch.setattr(settings, "s3_endpoint", "https://storage.invalid")
    monkeypatch.setattr(ingest_storage, "s3", Bucket)
    with factory() as session:
        user, kb = workspace(session)
        with seed_samples(session, kb, user):
            session.commit()
    assert ingest_worker.worker_once()
    assert ingest_worker.worker_once()
    with factory() as session:
        assert session.scalar(select(DocumentVersion.status)) == "published"
        key = session.scalar(select(StoredFile.object_key))
        with ingest_storage.stream(key) as source:
            assert source.read() == b"example"
