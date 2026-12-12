import hashlib
import io
import json
from datetime import datetime

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app import db, local_embedding, manage_index, rag_search
from app.config import settings
from app.models import (
    Document,
    DocumentChunk,
    DocumentVersion,
    KnowledgeBase,
    Shop,
    StoredFile,
)


@pytest.fixture
def downloads(monkeypatch):
    requests = []
    files = {
        name: (remote, hashlib.sha256(remote.encode()).hexdigest())
        for name, (remote, _) in manage_index.FILES.items()
    }
    monkeypatch.setattr(manage_index, "FILES", files)

    def fake(url, timeout):
        requests.append(url)
        return io.BytesIO(url.removeprefix(manage_index.BASE + "/").encode())

    monkeypatch.setattr(manage_index.urllib.request, "urlopen", fake)
    return requests


def test_download_pinned_repeat_and_conflict(tmp_path, downloads, monkeypatch):
    monkeypatch.setattr(settings, "local_embedding_dir", str(tmp_path))
    assert manage_index.main(["download"]) == 0
    assert manage_index.main(["download", "--directory", str(tmp_path)]) == 0
    assert downloads == [
        manage_index.BASE + "/onnx/model_quantized.onnx",
        manage_index.BASE + "/tokenizer.json",
    ]
    existing = tmp_path / "model.onnx"
    existing.write_bytes(b"keep")
    assert manage_index.main(["download"]) == 1
    assert existing.read_bytes() == b"keep"


def test_bad_download_leaves_no_partial_files(tmp_path, downloads, monkeypatch):
    monkeypatch.setitem(manage_index.FILES, "tokenizer.json", ("tokenizer.json", "0" * 64))
    assert manage_index.main(["download", "--directory", str(tmp_path)]) == 1
    assert len(downloads) == 2 and list(tmp_path.iterdir()) == []


@pytest.fixture
def versions(tmp_path, monkeypatch):
    engine = create_engine("sqlite://")
    db.Base.metadata.create_all(engine)
    factory = sessionmaker(engine)
    monkeypatch.setattr(db, "SessionLocal", factory)
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(settings, "local_embedding_dir", "fixture")
    monkeypatch.setattr(settings, "embedding_dim", 2)
    monkeypatch.setattr(settings, "embedding_api_key", "")
    monkeypatch.setattr(settings, "es_url", "")
    monkeypatch.setattr(local_embedding, "encode", lambda texts: [[1.0, 0.0] for _ in texts])
    with factory.begin() as session:
        session.add_all(
            [
                Shop(id="shop"),
                KnowledgeBase(id="kb", shop_id="shop"),
                StoredFile(id="file", shop_id="shop"),
                Document(id="doc", kb_id="kb"),
            ]
        )
        for i, vid in enumerate(["archive", "current", "withdrawn"]):
            session.add(
                DocumentVersion(
                    id=vid,
                    document_id="doc",
                    file_id="file",
                    version_no=i,
                    status="withdrawn" if i == 2 else "published",
                    valid_to=datetime(2024, 1, 1) if i == 0 else None,
                )
            )
            session.add(DocumentChunk(version_id=vid, content="售后规则"))
    yield rag_search.vector_file
    engine.dispose()


def test_rebuild_includes_history_and_rejects_disabled_or_withdrawn(versions, monkeypatch):
    assert manage_index.main(["rebuild", "--version-id", "withdrawn"]) == 1
    assert manage_index.main(["rebuild", "--version-id", "archive"]) == 0
    assert json.loads(versions("archive").read_text())[2] == [1.0, 0.0]
    assert not versions("current").exists()
    assert manage_index.main(["rebuild"]) == 0
    assert versions("current").exists() and not versions("withdrawn").exists()
    monkeypatch.setattr(settings, "local_embedding_dir", "")
    assert manage_index.main(["rebuild"]) == 1


def test_rebuild_continues_after_failure_but_returns_nonzero(versions, monkeypatch, capsys):
    original = rag_search.index_version

    def broken(session, vid):
        if vid == "archive":
            raise RuntimeError("sensitive provider response")
        original(session, vid)

    monkeypatch.setattr(rag_search, "index_version", broken)
    assert manage_index.main(["rebuild"]) == 1
    assert versions("current").exists()
    captured = capsys.readouterr()
    assert "archive" in captured.err and "sensitive" not in captured.err
    assert "成功 1，失败 1" in captured.out
