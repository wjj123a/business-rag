from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from hashlib import sha256
from io import BytesIO

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook
from openpyxl.styles import Border, Side
from sqlalchemy import create_engine, event, func, select
from sqlalchemy.orm import sessionmaker

from app import db, ingest, ingest_worker, rag
from app.auth import current_user
from app.config import settings
from app.ingest_parse import parse
from app.models import (
    DocumentChunk,
    DocumentVersion,
    IngestJob,
    KnowledgeBase,
    Member,
    OutboxEvent,
    Shop,
    StoredFile,
    UploadTask,
    User,
    utcnow,
)


@pytest.fixture
def api(tmp_path, monkeypatch):
    engine = create_engine(
        f"sqlite:///{tmp_path / 'test.db'}", connect_args={"check_same_thread": False}
    )

    @event.listens_for(engine, "connect")
    def foreign_keys(conn, _):
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=10000")

    db.Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(db, "SessionLocal", factory)
    for key in (
        "kafka_bootstrap",
        "redis_url",
        "s3_endpoint",
        "es_url",
        "api_key",
        "embedding_api_key",
        "local_embedding_dir",
        "rerank_api_key",
    ):
        monkeypatch.setattr(settings, key, "")
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    with factory.begin() as session:
        user = User(id="u", username="editor", is_admin=True)
        other = User(id="viewer", username="reader")
        session.add_all([user, other, Shop(id="s", name="商店", code="s")])
        session.flush()
        session.add(KnowledgeBase(id="kb", shop_id="s"))
        session.flush()
        session.add(Member(kb_id="kb", user_id="viewer", role="viewer"))
    app = FastAPI()
    app.include_router(ingest.router)
    app.dependency_overrides[current_user] = lambda: user
    with TestClient(app) as client:
        client.reader = other
        client.factory = factory
        yield client
    engine.dispose()


def begin(api, content, name="policy.md", **kw):
    reply = api.post(
        "/uploads",
        json={
            "kb_id": "kb",
            "filename": name,
            "size": len(content),
            "sha256": sha256(content).hexdigest(),
            **kw,
        },
    )
    assert reply.status_code == 200, reply.text
    return reply.json()


def upload(api, data, name="policy.md", **kw):
    task = begin(api, data, name, **kw)
    path = "/uploads/" + task["id"]
    assert api.put(path + "/parts/1", content=data).status_code == 200
    r = api.post(path + "/complete")
    assert r.status_code == 200, r.text
    assert api.post(path + "/complete").json() == r.json()
    assert begin(api, data, name, **kw)["version_id"] == r.json()["version_id"]
    return "/versions/" + r.json()["version_id"]


def docs(api):
    return api.get("/documents?kb_id=kb").json()


def process():
    assert ingest.worker_once()
    assert ingest.worker_once()


def test_resume_concurrent_and_checksum(api):
    one = b"a" * (4 * 1024**2)
    data = one + b"end"
    t = begin(api, data)
    path = "/uploads/" + t["id"]
    assert api.put(path + "/parts/2", content=b"x").status_code == 422
    assert api.put(path + "/parts/2", content=b"end").status_code == 200
    assert begin(api, data)["uploaded"] == [2]
    assert api.post(path + "/complete").status_code == 409
    assert api.put(path + "/parts/2", content=b"bad").status_code == 409
    assert api.put(path + "/parts/1", content=one).status_code == 200
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda _: api.post(path + "/complete").json(), range(2)))
    assert results[0] == results[1] and "version_id" in results[0]
    assert len(docs(api)) == 1
    assert api.get("/versions/" + results[0]["version_id"] + "/file").content == data
    invalid = begin(api, b"abc")
    path = "/uploads/" + invalid["id"]
    assert api.put(path + "/parts/1", content=b"xyz").status_code == 200
    assert api.post(path + "/complete").status_code == 422
    assert begin(api, b"abc")["id"] != invalid["id"]


def test_publish_history_and_permissions(api):
    path = upload(api, "# 退货\n七天".encode())
    assert api.post(path + "/publish").status_code == 409
    process()
    assert docs(api)[0]["status"] == "ready"
    api.app.dependency_overrides[current_user] = lambda: api.reader
    assert docs(api) == []
    assert api.get(path + "/file").status_code == 404
    assert api.post(path + "/publish").status_code == 403
    assert (
        api.post(
            "/uploads",
            json={"kb_id": "kb", "filename": "x.md", "size": 1, "sha256": "0" * 64},
        ).status_code
        == 403
    )
    api.app.dependency_overrides[current_user] = lambda: User(id="u", is_admin=True)
    assert (
        api.post(path + "/publish", json={"valid_from": "2025-01-01T00:00:00+08:00"}).status_code
        == 200
    )
    doc = docs(api)[0]["id"]
    path2 = upload(api, b"v2", document_id=doc)
    process()
    assert (
        api.post(path2 + "/publish", json={"valid_from": "2025-01-01T00:00:00+08:00"}).status_code
        == 409
    )
    assert (
        api.post(path2 + "/publish", json={"valid_from": "2025-02-01T00:00:00+08:00"}).status_code
        == 200
    )
    newest, old = docs(api)
    assert old["valid_to"] == newest["valid_from"] == "2025-01-31T16:00:00+00:00"
    assert api.post(path2 + "/withdraw").status_code == 200
    api.app.dependency_overrides[current_user] = lambda: api.reader
    assert api.get(path2 + "/file").status_code == 404


def test_withdraw_blocks_all_downloads_and_only_admin_can_delete(api):
    path = upload(api, b"rules")
    process()
    assert api.delete(path).status_code == 409
    assert api.post(path + "/publish").is_success
    assert api.delete(path).status_code == 409
    assert api.get(path + "/file").content == b"rules"
    assert api.post(path + "/withdraw").is_success
    assert api.get(path + "/file").status_code == 410
    assert api.get(path + "/review").status_code == 410
    assert docs(api)[0]["status"] == "withdrawn"

    api.app.dependency_overrides[current_user] = lambda: api.reader
    assert api.delete(path).status_code == 403
    with api.factory.begin() as session:
        session.scalar(select(Member)).role = "editor"
    assert api.get(path + "/file").status_code == 410
    assert api.delete(path).status_code == 403
    with api.factory.begin() as session:
        session.scalar(select(Member)).role = "admin"
    assert api.delete(path).json() == {"status": "deleted"}
    assert docs(api) == []
    assert api.delete(path).status_code == 404
    for endpoint in ("/file", "/review", "/preview"):
        assert api.get(path + endpoint).status_code == 404
    for action in ("/publish", "/withdraw", "/retry"):
        assert api.post(path + action).status_code == 404


def test_deleted_version_does_not_break_shared_file_or_reupload(api):
    data = b"shared policy"
    first = upload(api, data)
    process()
    assert api.post(first + "/publish").is_success
    doc = docs(api)[0]["id"]
    second = upload(api, data, document_id=doc)
    process()
    assert api.post(second + "/publish").is_success
    assert api.post(second + "/withdraw").is_success
    assert api.delete(second).is_success
    assert [d["version_no"] for d in docs(api)] == [1]
    assert api.get(first + "/file").content == data
    with api.factory() as session:
        assert session.scalar(select(func.count()).select_from(StoredFile)) == 1
        uid = session.scalar(
            select(UploadTask.id).where(UploadTask.version_id == second.split("/")[-1])
        )
    assert api.post(f"/uploads/{uid}/complete").status_code == 410
    third = upload(api, data, document_id=doc)
    assert third != second
    assert [d["version_no"] for d in docs(api)] == [3, 1]


def test_index_failure_reuses_stable_chunks_and_retry(api, monkeypatch):
    path = upload(api, b"# Policy\nreturns in 7 days")
    assert ingest.worker_once()
    calls = []

    def outage(session, vid):
        calls.append(
            list(session.scalars(select(DocumentChunk.id).where(DocumentChunk.version_id == vid)))
        )
        raise TimeoutError("sensitive upstream detail")

    monkeypatch.setattr(rag, "index_version", outage)
    for _ in range(3):
        with api.factory.begin() as s:
            s.scalar(select(IngestJob)).next_run_at = utcnow() - timedelta(seconds=1)
        assert ingest.worker_once()
    assert calls[0] and calls[0] == calls[1] == calls[2]
    assert docs(api)[0]["status"] == "failed"
    assert "sensitive" not in docs(api)[0]["error"]
    monkeypatch.setattr(rag, "index_version", lambda db, vid: None)
    assert api.post(path + "/retry").status_code == 200
    assert ingest.worker_once()
    assert docs(api)[0]["status"] == "ready"


def test_expired_lease_and_late_worker(api):
    upload(api, b"one")
    old = ingest_worker._claim()
    with api.factory.begin() as s:
        s.scalar(select(IngestJob)).lease_until = datetime(2020, 1, 1)
    ingest_worker._recover()
    ingest_worker._run(*old)
    assert docs(api)[0]["status"] == "queued"
    with api.factory.begin() as s:
        assert not s.scalar(select(DocumentChunk))
        s.scalar(select(IngestJob)).next_run_at = utcnow()
    process()
    assert docs(api)[0]["status"] == "ready"


def excel():
    b = Workbook()
    w = b.active
    w.title = "区域月报"
    w.append(["2025 年销售额（万元）"])
    w.merge_cells("A1:D1")
    w.append(["地区\n月份", "一月", "二月", "三月"])
    w["A2"].border = Border(diagonal=Side(style="thin"), diagonalDown=True)
    w.append(["华东", 10, 12, "=4+4"])
    w.append(["合计", 10, 12, 8])
    w.append([])
    w.append(["地区", "SKU", "月份", "销售额(元)"])
    w.append(["华南", "A1", "2025-02", 19.5])
    w.append([None, "A2", "2025-02", 15])
    w.merge_cells("A7:A8")
    data = BytesIO()
    b.save(data)
    return data.getvalue()


def test_excel_review_preserves_source_and_reindexes(api):
    path = upload(api, excel(), "月报.xlsx")
    assert ingest.worker_once()
    assert docs(api)[0]["status"] == "review"
    first, second = api.get(path + "/review").json()
    assert "斜线" in first["issue"] and "公式" in first["issue"]
    assert second["approved"] and second["facts"][-1]["region"] == "华南"
    cells = {f["cell_addr"]: f for f in first["facts"]}
    assert cells["B3"]["period"] == "2025-01"
    assert cells["B3"]["unit"] == "万元"
    assert cells["D3"]["formula"] == "=4+4" and cells["D3"]["value"] is None
    assert cells["B4"]["role"] == "total"
    url = path + "/review/" + first["id"]
    assert api.put(url, json={"approved": True, "facts": first["facts"]}).status_code == 422
    cells["D3"]["value"] = "8"
    assert api.put(url, json={"approved": True, "facts": first["facts"]}).status_code == 200
    assert ingest.worker_once()
    assert docs(api)[0]["status"] == "ready"
    with api.factory() as s:
        c = s.scalar(select(DocumentChunk).where(DocumentChunk.locator == "区域月报!D3"))
        assert "8万元" in c.content and "销售额" in c.content
        source = api.get(path + f"/source/{c.chunk_no}").json()
        assert source["sheet"] == "区域月报" and source["area"] == "A1:D4"
        assert source["merged"] == ["A1:D1"] and source["diagonal"] == {"A2": "地区\n月份"}
        assert source["rows"][2]["cells"][3] == {"anchor": None, "value": "=4+4", "hit": True}
        assert source["approved"]


def test_merged_multi_header(tmp_path):
    b = Workbook()
    w = b.active
    w.append(["地区", "SKU", "销售额(元)", None])
    w.append([None, None, "1月", "2月"])
    w.merge_cells("A1:A2")
    w.merge_cells("B1:B2")
    w.merge_cells("C1:D1")
    w.append(["华东", 12, 100, 50])
    w["B3"].number_format = "0000"
    path = tmp_path / "table.xlsx"
    b.save(path)
    t = parse(path, ".xlsx").tables[0]
    assert not t.issue
    assert [(f["sku"], f["period"], f["unit"]) for f in t.facts] == [
        ("0012", "01", "元"),
        ("0012", "02", "元"),
    ]


def test_word_and_text(tmp_path):
    from docx import Document

    d = Document()
    d.add_heading("发货", 1)
    d.add_paragraph("48 小时内发货")
    t = d.add_table(rows=2, cols=1)
    t.cell(0, 0).text = "地区"
    t.cell(1, 0).text = "华南"
    p = tmp_path / "test.docx"
    d.save(p)
    pieces = parse(p, ".docx").pieces
    assert any("48 小时" in x.content and "第 2 段" in x.locator for x in pieces)
    assert any("地区 = 华南" in x.content for x in pieces)
    txt = tmp_path / "one.txt"
    txt.write_bytes("退货说明".encode("gb18030"))
    assert parse(txt, ".txt").pieces[0].content == "退货说明"


def test_outbox_and_file_dedup(api):
    upload(api, b"same", "a.md")
    upload(api, b"same", "b.md")
    with api.factory() as s:
        assert s.scalar(select(func.count()).select_from(StoredFile)) == 1
        assert s.scalar(select(func.count()).select_from(DocumentVersion)) == 2
        assert s.scalar(select(func.count()).select_from(OutboxEvent)) == 2


def test_resume_reconciles_missing_staging_file(api):
    from app import ingest_storage as storage

    content = b"resume"
    task = begin(api, content)
    path = "/uploads/" + task["id"]
    assert api.put(path + "/parts/1", content=content).status_code == 200
    key = storage.staging(task["id"], 1, sha256(content).hexdigest())
    storage.local(key).unlink()
    assert begin(api, content)["uploaded"] == []
    assert api.post(path + "/complete").status_code == 409
    assert api.put(path + "/parts/1", content=content).status_code == 200
    assert api.post(path + "/complete").status_code == 200


@pytest.mark.parametrize("damage", ["missing", "truncated", "same_size"])
def test_merge_preserves_good_parts_for_resume(api, damage):
    from app import ingest_storage as storage

    first, last = b"a" * (4 * 1024**2), b"end"
    content = first + last
    task = begin(api, content)
    path = "/uploads/" + task["id"]
    assert api.put(path + "/parts/1", content=first).is_success
    assert api.put(path + "/parts/2", content=last).is_success
    part = storage.local(storage.staging(task["id"], 2, sha256(last).hexdigest()))
    if damage == "missing":
        part.unlink()
    else:
        part.write_bytes(b"e" if damage == "truncated" else b"bad")

    reply = api.post(path + "/complete")
    assert reply.status_code == 409
    assert "2" in reply.json()["detail"]
    assert not docs(api)
    assert not list(storage.local("originals").glob("*"))
    resumed = begin(api, content)
    assert resumed["id"] == task["id"]
    assert resumed["uploaded"] == [1]
    assert api.put(path + "/parts/2", content=last).is_success
    vid = api.post(path + "/complete").json()["version_id"]
    assert api.get("/versions/" + vid + "/file").content == content


def test_local_merge_does_not_read_back_complete_file(api, monkeypatch):
    from app import ingest_storage as storage

    keys = []
    stream = storage.stream

    def tracked(key):
        keys.append(key)
        return stream(key)

    monkeypatch.setattr(storage, "stream", tracked)
    upload(api, b"one pass")
    assert len(keys) == 1 and keys[0].startswith("parts/")


def test_local_write_failure_leaves_no_partial_files(api, monkeypatch):
    from app import ingest_storage as storage

    content = b"retry"
    task = begin(api, content)
    path = "/uploads/" + task["id"]

    def fail(*args):
        raise OSError("temporary storage problem")

    with monkeypatch.context() as patch:
        patch.setattr(storage.os, "replace", fail)
        assert api.put(path + "/parts/1", content=content).status_code == 503
    assert not list(storage.local("parts/" + task["id"]).iterdir())
    assert api.put(path + "/parts/1", content=content).is_success
    with monkeypatch.context() as patch:
        patch.setattr(storage.os, "replace", fail)
        assert api.post(path + "/complete").status_code == 503
    assert not list(storage.local("originals").iterdir())
    assert begin(api, content)["uploaded"] == [1]
    assert api.post(path + "/complete").is_success


def test_kafka_redelivery_missing_event_and_retry(api, monkeypatch):
    from types import SimpleNamespace

    queue = []

    class Broker:
        down = True

        def send(self, topic, value, key):
            if self.down:
                raise TimeoutError()
            queue.append(SimpleNamespace(value=value))
            return self

        def get(self, timeout):
            return None

        def poll(self, **kwargs):
            return {0: [queue.pop(0)]} if queue else {}

        def commit(self):
            pass

    broker = Broker()
    monkeypatch.setattr(settings, "kafka_bootstrap", "broker:9092")
    monkeypatch.setattr(ingest_worker, "_producer", lambda *_: broker)
    monkeypatch.setattr(ingest_worker, "_consumer", lambda *_: broker)
    upload(api, b"hello")
    assert not ingest.worker_once()
    with api.factory.begin() as s:
        event = s.scalar(select(OutboxEvent))
        assert event.status == "pending" and event.attempt == 1
        event.available_at = utcnow()
    broker.down = False
    assert ingest.relay_once()
    queue.clear()
    with api.factory.begin() as s:
        s.scalar(select(OutboxEvent)).sent_at = utcnow() - timedelta(hours=1)
    assert ingest.worker_once()
    assert ingest.relay_once()
    queue.append(queue[0])
    assert ingest.worker_once()
    assert not ingest.worker_once()
    assert docs(api)[0]["status"] == "ready"
    with api.factory() as s:
        assert s.scalar(select(func.count()).select_from(DocumentChunk)) == 1


def test_s3_copy_merge_and_download(api, monkeypatch):
    from app import ingest_storage as storage

    objects = {}
    copied = {}

    class Bucket:
        def put_object(self, Key, Body, **kw):
            objects[Key] = Body
            return self.head_object(Key)

        def head_object(self, Key, **kw):
            return {
                "ETag": sha256(objects[Key]).hexdigest(),
                "ContentLength": len(objects[Key]),
            }

        def create_multipart_upload(self, **kw):
            return {"UploadId": "multipart"}

        def upload_part_copy(self, UploadId, PartNumber, CopySource, **kw):
            assert UploadId == "multipart"
            copied[PartNumber] = objects[CopySource["Key"]]
            return {"CopyPartResult": {"ETag": "copy"}}

        def complete_multipart_upload(self, Key, MultipartUpload, **kw):
            assert all(p["ETag"] == "copy" for p in MultipartUpload["Parts"])
            objects[Key] = b"".join(copied[p["PartNumber"]] for p in MultipartUpload["Parts"])

        def get_object(self, Key, **kw):
            return {"Body": BytesIO(objects[Key])}

        def download_file(self, bucket, key, name):
            from pathlib import Path

            Path(name).write_bytes(objects[key])

        def delete_object(self, Key, **kw):
            objects.pop(Key, None)

    monkeypatch.setattr(settings, "s3_endpoint", "https://example.invalid")
    monkeypatch.setattr(storage, "s3", Bucket)
    path = upload(api, b"sample")
    process()
    assert docs(api)[0]["status"] == "ready"
    assert len(objects) == 1
    assert api.get(path + "/file").content == b"sample"


def _shipping_pdf():
    from pypdf import PdfWriter
    from pypdf.generic import DecodedStreamObject, DictionaryObject
    from pypdf.generic import NameObject as Name

    pdf = PdfWriter()
    page = pdf.add_blank_page(400, 400)
    font = DictionaryObject(
        {
            Name("/Type"): Name("/Font"),
            Name("/Subtype"): Name("/Type1"),
            Name("/BaseFont"): Name("/Helvetica"),
        }
    )
    page[Name("/Resources")] = DictionaryObject(
        {Name("/Font"): DictionaryObject({Name("/F1"): font})}
    )
    body = DecodedStreamObject()
    body.set_data(b"BT /F1 12 Tf 72 300 Td (Shipping policy) Tj ET")
    page.replace_contents(body)
    out = BytesIO()
    pdf.write(out)
    return out.getvalue()


def test_pdf_text_page(tmp_path):
    path = tmp_path / "sample.pdf"
    path.write_bytes(_shipping_pdf())
    pieces = parse(path, ".pdf").pieces
    assert pieces[0].locator == "第 1 页" and pieces[0].content == "Shipping policy"


def test_pdf_empty_incremental_xref_ingests_original(api):
    # Some exporters append a trailer-only update. The previous xref is still valid.
    import re

    raw = _shipping_pdf()
    prev = int(raw.rsplit(b"startxref", 1)[1].split()[0])
    trailer = re.search(rb"trailer\s*<<(.*?)>>", raw, re.DOTALL)[1]
    raw += (
        b"xref\ntrailer\n<<" + trailer + f"/Prev {prev}>>\nstartxref\n{len(raw)}\n%%EOF\n".encode()
    )
    url = upload(api, raw, name="incremental.pdf")
    process()
    doc = docs(api)[0]
    assert doc["status"] == "ready", doc["error"]
    with api.factory() as session:
        piece = session.scalars(select(DocumentChunk)).one()
        assert piece.locator == "第 1 页"
        assert piece.content == "Shipping policy"
    assert api.get(url + "/file").content == raw


def test_pdf_unreadable_reports_actionable_error(api):
    upload(api, b"%PDF-1.7\ntruncated", name="broken.pdf")
    assert ingest.worker_once()
    doc = docs(api)[0]
    assert doc["status"] == "failed"
    assert "重新导出" in doc["error"]


def test_scanned_page_preserves_pagination_and_editor_preview(api, monkeypatch):
    from types import SimpleNamespace

    from pypdf import PdfReader, PdfWriter

    from app import ingest_pdf

    image = pytest.importorskip("PIL.Image")
    scan = BytesIO()
    image.new("RGB", (320, 240), "white").save(scan, format="PDF")
    writer = PdfWriter()
    writer.add_page(PdfReader(BytesIO(_shipping_pdf())).pages[0])
    writer.add_page(PdfReader(scan).pages[0])
    out = BytesIO()
    writer.write(out)
    calls = []

    def recognize(bitmap):
        calls.append(bitmap.size)
        return SimpleNamespace(txts=("图片中的配送条款", "仅限现货"))

    monkeypatch.setattr(ingest_pdf, "_engine", lambda: recognize)
    url = upload(api, out.getvalue(), name="mixed.pdf") + "/preview"
    assert api.get(url).status_code == 409
    process()
    assert len(calls) == 1
    first = api.get(url + "?limit=1").json()
    assert first["total"] == 2 and first["items"][0]["content"] == "Shipping policy"
    assert api.get(url + "?offset=1").json()["items"] == [
        {
            "chunk_no": 2,
            "kind": "ocr",
            "locator": "第 2 页（OCR）",
            "content": "图片中的配送条款\n仅限现货",
        }
    ]
    page = url.removesuffix("/preview") + "/source/2"
    scan = api.get(page)
    assert scan.headers["content-type"] == "image/jpeg"
    assert scan.headers["cache-control"] == "private, no-store"
    assert image.open(BytesIO(scan.content)).size == (960, 720)
    assert len(calls) == 1
    api.app.dependency_overrides[current_user] = lambda: api.reader
    assert api.get(page).status_code == 403
    assert api.get(url).status_code == 403


def test_source_uses_exact_version_and_respects_review_and_withdrawal(api):
    from docx import Document

    first = upload(api, "# 规则\n退货时限\n\n换货时限".encode())
    assert docs(api)[0]["stage"] == "parse"
    assert api.get(first + "/source/1").status_code == 409
    assert ingest.worker_once()
    assert docs(api)[0]["stage"] == "index" and not docs(api)[0]["vectors_enabled"]
    assert ingest.worker_once()
    lines = api.get(first + "/source/1").json()["rows"]
    assert [r["value"] for r in lines if r["hit"]] == ["退货时限"]
    assert api.get(first + "/source/99").status_code == 404
    word = Document()
    word.add_paragraph("新版说明")
    word.add_table(rows=1, cols=1).cell(0, 0).text = "地区"
    out = BytesIO()
    word.save(out)
    second = upload(api, out.getvalue(), "新规则.docx", document_id=docs(api)[0]["id"])
    process()
    assert docs(api)[0]["filename"] == "新规则.docx"
    assert api.get(second + "/source/1").json()["rows"][0]["value"] == "新版说明"
    assert api.get(second + "/source/2").json()["rows"][0]["value"] == "地区"
    assert api.post(second + "/publish").is_success
    assert api.post(second + "/withdraw").is_success
    assert api.get(second + "/source/1").status_code == 410
    assert api.delete(second).is_success
    assert api.get(second + "/source/1").status_code == 404
    assert api.get(first + "/source/1").is_success
    api.app.dependency_overrides[current_user] = lambda: User(
        id="other", is_admin=True, workspace_id="other-workspace"
    )
    assert api.get(first + "/source/1").status_code == 403
    assert api.get(first + "/preview").status_code == 403


def test_pdf_password_requires_readable_copy(tmp_path):
    from pypdf import PdfWriter

    from app.ingest_parse import ParseError

    writer = PdfWriter()
    writer.add_blank_page(400, 400)
    writer.encrypt("test-document-password")
    path = tmp_path / "locked.pdf"
    writer.write(path)
    with pytest.raises(ParseError, match="密码"):
        parse(path, ".pdf")
