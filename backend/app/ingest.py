"""Knowledge-base uploads, asynchronous ingestion, review and version publication."""

import mimetypes
from datetime import UTC, datetime
from decimal import Decimal
from hashlib import sha256
from pathlib import Path
from typing import Literal
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from starlette.concurrency import run_in_threadpool

from . import ingest_storage as storage
from .auth import current_user, membership, require_kb
from .config import settings
from .db import get_db
from .ingest_parse import EXTENSIONS, ParseError
from .ingest_worker import enqueue, locked, prepare_index, relay_once, worker_once
from .models import (
    Document,
    DocumentChunk,
    DocumentVersion,
    IngestJob,
    KnowledgeBase,
    SheetFact,
    SheetTable,
    Shop,
    StoredFile,
    UploadPart,
    UploadTask,
    utcnow,
)

__all__ = ["relay_once", "router", "worker_once"]
router = APIRouter(tags=["文档入库"])


class Upload(BaseModel):
    kb_id: str
    document_id: str | None = None
    filename: str = Field(min_length=1, max_length=240)
    size: int = Field(gt=0)
    sha256: str = Field(pattern=r"^[a-fA-F0-9]{64}$")


def ensure(condition, code, detail):
    if not condition:
        raise HTTPException(code, detail)


def _editor(db, user, kb_id):
    return membership(db, user, kb_id) in ("admin", "editor")


def _reusable_version(db, vid):
    version = db.get(DocumentVersion, vid)
    return version is not None and version.status not in ("withdrawn", "deleted")


def _task(db, user, uid, lock=False):
    task = locked(db, UploadTask, uid) if lock else db.get(UploadTask, uid)
    ensure(task and task.user_id == user.id, 404, "上传任务不存在")
    require_kb(db, user, task.kb_id, "editor")
    return task


@router.post("/uploads")
def initiate(body: Upload, db=Depends(get_db), user=Depends(current_user)):
    require_kb(db, user, body.kb_id, "editor")
    ext = Path(body.filename).suffix.lower()
    ensure(
        ext in EXTENSIONS and not any(x in body.filename for x in ("/", "\\", "\0", "\r", "\n")),
        422,
        "请选择 PDF、DOCX、MD、TXT 或 XLSX 文件",
    )
    ensure(
        body.size <= settings.max_upload_bytes,
        413,
        f"文件超过上限 {settings.max_upload_bytes // 1048576} MiB",
    )
    # Serialize the small init transaction only. Concurrent requests for the same
    # user, KB, target, name and digest must see the same upload ID.
    locked(db, KnowledgeBase, body.kb_id)
    if body.document_id:
        doc = db.get(Document, body.document_id)
        ensure(doc and doc.kb_id == body.kb_id, 404, "目标文档不存在")
    digest = body.sha256.lower()
    q = select(UploadTask).where(
        UploadTask.kb_id == body.kb_id,
        UploadTask.user_id == user.id,
        UploadTask.document_id == body.document_id,
        UploadTask.filename == body.filename,
        UploadTask.sha256 == digest,
        UploadTask.size == body.size,
        UploadTask.status != "failed",
    )
    task = db.scalar(q.order_by(UploadTask.created_at.desc()).limit(1))
    if task:
        task = locked(db, UploadTask, task.id)
        if task.status == "failed" or (
            task.version_id and not _reusable_version(db, task.version_id)
        ):
            task = None
    if not task:
        task = UploadTask(
            kb_id=body.kb_id,
            user_id=user.id,
            document_id=body.document_id,
            filename=body.filename,
            size=body.size,
            sha256=digest,
            status="uploading",
            part_size=(8 if settings.s3_endpoint else 4) * 1024**2,
            object_key=f"originals/{uuid4().hex}{ext}",
        )
        db.add(task)
        db.flush()
    parts = []
    for part in db.scalars(
        select(UploadPart).where(UploadPart.upload_id == task.id).order_by(UploadPart.part_no)
    ):
        try:
            present = bool(task.version_id) or storage.confirmed(task.id, part)
        except Exception as exc:
            raise HTTPException(503, "暂时无法核对分片，稍后可继续上传") from exc
        if present:
            parts.append(part.part_no)
        else:
            db.delete(part)
    result = {
        "id": task.id,
        "part_size": task.part_size,
        "uploaded": parts,
        "version_id": task.version_id,
    }
    db.commit()
    if not result["version_id"]:
        storage.remember(result["id"], parts, replace=True)
    return result


def _part_size(db, user, uid, n):
    task = _task(db, user, uid)
    ensure(task.status == "uploading", 409, "上传已结束，请重新初始化")
    size = min(task.part_size, task.size - (n - 1) * task.part_size)
    ensure(n >= 1 and size > 0, 422, "分片编号越界")
    db.rollback()
    return size


def _accept(db, user, uid, n, data):
    digest = sha256(data).hexdigest()
    key = storage.staging(uid, n, digest)
    try:
        etag = storage.write_part(key, data, digest)
    except Exception as exc:
        raise HTTPException(503, "分片存储失败，稍后可续传") from exc
    task = _task(db, user, uid, True)
    old = db.scalar(select(UploadPart).where(UploadPart.upload_id == uid, UploadPart.part_no == n))
    if task.status != "uploading" or (old and old.checksum != digest):
        db.rollback()
        storage.cleanup([key])
        raise HTTPException(409, "任务已结束或该编号已有不同内容，请重新初始化")
    if old:
        old.etag = etag
    else:
        db.add(UploadPart(upload_id=uid, part_no=n, checksum=digest, etag=etag, size=len(data)))
    db.commit()
    storage.remember(uid, [n])
    return {"part_no": n, "checksum": digest}


@router.put("/uploads/{uid}/parts/{n}")
async def part(uid: str, n: int, request: Request, db=Depends(get_db), user=Depends(current_user)):
    size = await run_in_threadpool(_part_size, db, user, uid, n)
    buf = bytearray()
    async for data in request.stream():
        ensure(len(buf) + len(data) <= size, 413, "分片过大")
        buf.extend(data)
    ensure(len(buf) == size, 422, "分片长度不符")
    return await run_in_threadpool(_accept, db, user, uid, n, bytes(buf))


@router.post("/uploads/{uid}/complete")
def complete(uid: str, db=Depends(get_db), user=Depends(current_user)):
    task = _task(db, user, uid, True)
    if task.version_id:
        ensure(_reusable_version(db, task.version_id), 410, "该版本已不可用，请重新上传。")
        return {"version_id": task.version_id}
    ensure(task.status == "uploading", 409, "任务已失败，请重新初始化")
    count = (task.size + task.part_size - 1) // task.part_size
    parts = list(
        db.scalars(
            select(UploadPart).where(UploadPart.upload_id == uid).order_by(UploadPart.part_no)
        )
    )
    ensure([p.part_no for p in parts] == list(range(1, count + 1)), 409, "仍有未上传的分片")
    garbage = [storage.staging(uid, p.part_no, p.checksum) for p in parts]
    try:
        storage.merge(task, parts)
    except storage.InvalidParts as exc:
        # A concurrent retry may already have replaced the staging file and
        # be waiting on this task lock. Invalidate only the database receipts.
        remaining = []
        for part in parts:
            if part.part_no in exc.numbers:
                db.delete(part)
            else:
                remaining.append(part.part_no)
        db.commit()
        storage.remember(uid, remaining, replace=True)
        raise HTTPException(409, str(exc)) from exc
    except storage.BadUpload as exc:
        task.status = "failed"
        task.error = str(exc)
        db.commit()
        storage.cleanup(garbage)
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(503, "合并未完成，可稍后重试。请核对对象存储和分片。") from exc
    kb = db.get(KnowledgeBase, task.kb_id)
    locked(db, Shop, kb.shop_id)
    file = db.scalar(
        select(StoredFile).where(
            StoredFile.shop_id == kb.shop_id,
            StoredFile.sha256 == task.sha256,
            StoredFile.size == task.size,
        )
    )
    if file is None:
        file = StoredFile(
            shop_id=kb.shop_id,
            sha256=task.sha256,
            size=task.size,
            object_key=task.object_key,
            mime=mimetypes.guess_type(task.filename)[0] or "application/octet-stream",
        )
        db.add(file)
    elif file.object_key != task.object_key:
        garbage.append(task.object_key)
    if task.document_id:
        doc = locked(db, Document, task.document_id)
        ensure(doc and doc.kb_id == task.kb_id, 404, "目标文档不存在")
    else:
        doc = Document(kb_id=task.kb_id, title=task.filename)
        db.add(doc)
    db.flush()
    latest = db.scalar(
        select(func.max(DocumentVersion.version_no)).where(DocumentVersion.document_id == doc.id)
    )
    version = DocumentVersion(
        document_id=doc.id,
        file_id=file.id,
        version_no=(latest or 0) + 1,
        status="queued",
    )
    db.add(version)
    db.flush()
    task.version_id = version.id
    task.status = "completed"
    enqueue(db, version, "parse")
    vid = version.id
    db.commit()
    storage.cleanup(garbage)
    storage.remember(uid, [], replace=True)
    return {"version_id": vid}


def _iso(date):
    return date.replace(tzinfo=UTC).isoformat() if date else None


@router.get("/documents")
def documents(kb_id: str, db=Depends(get_db), user=Depends(current_user)):
    from .rag_search import embeds_enabled

    require_kb(db, user, kb_id)
    editor = _editor(db, user, kb_id)
    # A new version may have a different filename and even a different format.
    files = (
        select(UploadTask.version_id, func.max(UploadTask.filename).label("name"))
        .where(UploadTask.kb_id == kb_id, UploadTask.version_id.is_not(None))
        .group_by(UploadTask.version_id)
        .subquery()
    )
    q = (
        select(Document, DocumentVersion, files.c.name, IngestJob.stage, IngestJob.attempt)
        .select_from(Document)
        .join(DocumentVersion, Document.id == DocumentVersion.document_id)
        .outerjoin(files, files.c.version_id == DocumentVersion.id)
        .outerjoin(IngestJob, IngestJob.version_id == DocumentVersion.id)
        .where(Document.kb_id == kb_id, DocumentVersion.status != "deleted")
    )
    if not editor:
        q = q.where(DocumentVersion.status == "published")
    vectors = embeds_enabled()
    return [
        {
            "id": d.id,
            "title": d.title,
            "filename": filename or d.title,
            **({"stage": stage, "attempt": attempt, "vectors_enabled": vectors} if editor else {}),
            "version_id": v.id,
            "version_no": v.version_no,
            "status": v.status,
            "error": v.error,
            "created_at": _iso(v.created_at),
            "valid_from": _iso(v.valid_from),
            "valid_to": _iso(v.valid_to),
        }
        for d, v, filename, stage, attempt in db.execute(
            q.order_by(DocumentVersion.created_at.desc())
        )
    ]


def _version(db, user, vid, role="viewer", lock=False):
    v = db.get(DocumentVersion, vid)
    ensure(v, 404, "文档版本不存在")
    d = db.get(Document, v.document_id)
    require_kb(db, user, d.kb_id, role)
    if lock:
        locked(db, Document, d.id)
        v = locked(db, DocumentVersion, vid)
    ensure(v and v.status != "deleted", 404, "文档版本不存在")
    if role == "viewer" and not _editor(db, user, d.kb_id):
        ensure(v.status == "published", 404, "该文档尚不可读")
    return v


def _readable_version(db, user, vid, role="viewer"):
    v = _version(db, user, vid, role)
    ensure(v.status != "withdrawn", 410, "该版本已撤回，无法查看或下载。")
    return v


class Window(BaseModel):
    valid_from: datetime | None = None
    valid_to: datetime | None = None


def _utc(d):
    return d.astimezone(UTC).replace(tzinfo=None) if d and d.tzinfo else d


@router.post("/versions/{vid}/publish")
def publish(vid: str, body: Window | None = None, db=Depends(get_db), user=Depends(current_user)):
    v = _version(db, user, vid, "admin", True)
    ensure(v.status == "ready", 409, "仅就绪版本可发布")
    body = body or Window()
    start = _utc(body.valid_from) or utcnow()
    end = _utc(body.valid_to)
    others = list(
        db.scalars(
            select(DocumentVersion)
            .where(
                DocumentVersion.document_id == v.document_id,
                DocumentVersion.status == "published",
            )
            .order_by(DocumentVersion.valid_from)
        )
    )
    for prev in others:
        when = prev.valid_from or datetime.min
        ensure(when != start, 409, "已有相同生效时间的版本")
        if when > start:
            ensure(end is None or end <= when, 409, "有效期与已安排的版本重叠")
            end = end or when
            break
        if prev.valid_to is None or prev.valid_to > start:
            prev.valid_to = start
    ensure(end is None or end > start, 422, "截止时间必须晚于生效时间")
    v.status = "published"
    v.valid_from = start
    v.valid_to = end
    v.published_at = utcnow()
    db.commit()
    return {"status": "published"}


@router.post("/versions/{vid}/withdraw")
def withdraw(vid: str, db=Depends(get_db), user=Depends(current_user)):
    v = _version(db, user, vid, "admin", True)
    ensure(v.status == "published", 409, "仅已发布版本可撤回")
    v.status = "withdrawn"
    db.commit()
    return {"status": "withdrawn"}


@router.delete("/versions/{vid}")
def delete_version(vid: str, db=Depends(get_db), user=Depends(current_user)):
    v = _version(db, user, vid, "admin", True)
    ensure(v.status == "withdrawn", 409, "只能删除已撤回的版本。")
    # Preserve citation lineage, monotonic version numbers and shared file references.
    v.status = "deleted"
    db.commit()
    return {"status": "deleted"}


@router.post("/versions/{vid}/retry")
def retry(vid: str, db=Depends(get_db), user=Depends(current_user)):
    v = _version(db, user, vid, "editor", True)
    ensure(v.status == "failed", 409, "仅失败版本可重试")
    job = db.scalar(select(IngestJob).where(IngestJob.version_id == vid))
    enqueue(db, v, job.stage if job else "parse")
    db.commit()
    return {"status": "queued"}


@router.get("/versions/{vid}/preview")
def preview(
    vid: str,
    offset: int = Query(0, ge=0),
    limit: int = Query(10, ge=1, le=50),
    db=Depends(get_db),
    user=Depends(current_user),
):
    version = _readable_version(db, user, vid, "editor")
    ensure(version.status in ("ready", "published"), 409, "请等待文档处理完成。")
    match = DocumentChunk.version_id == vid
    total = db.scalar(select(func.count()).select_from(DocumentChunk).where(match))
    q = (
        select(
            DocumentChunk.chunk_no, DocumentChunk.kind, DocumentChunk.locator, DocumentChunk.content
        )
        .where(match)
        .order_by(DocumentChunk.chunk_no)
        .offset(offset)
        .limit(limit)
    )
    return {"items": db.execute(q).mappings().all(), "total": total}


@router.get("/versions/{vid}/source/{chunk_no}")
def source(vid: str, chunk_no: int, db=Depends(get_db), user=Depends(current_user)):
    """Resolve a persisted chunk to a small part of the same authorized original."""
    from . import ingest_source

    version = _readable_version(db, user, vid, "editor")
    ensure(version.status in ("ready", "published"), 409, "请等待文档处理完成。")
    chunk = db.scalar(select(DocumentChunk).filter_by(version_id=vid, chunk_no=chunk_no))
    ensure(chunk, 404, "未找到该版本的切片。")
    table = (
        db.scalar(select(SheetTable).filter_by(version_id=vid, id=chunk.table_id))
        if chunk.table_id
        else None
    )
    name = (
        db.scalar(select(UploadTask.filename).where(UploadTask.version_id == vid))
        or db.get(Document, version.document_id).title
    )
    key = db.get(StoredFile, version.file_id).object_key
    headers = {"Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff"}
    ensure(ingest_source.available.acquire(timeout=2), 503, "原件预览繁忙，请稍后重试。")
    try:
        with storage.original(key) as path:
            data = ingest_source.excerpt(path, Path(name).suffix.lower(), chunk.locator, table)
    except ParseError as exc:
        raise HTTPException(422, str(exc)) from exc
    except Exception as exc:
        raise HTTPException(503, "原件预览暂不可用，可重试或下载原件核对。") from exc
    finally:
        ingest_source.available.release()
    if isinstance(data, bytes):
        return Response(data, media_type="image/jpeg", headers=headers)
    return JSONResponse(data, headers=headers)


@router.get("/versions/{vid}/file")
def download(vid: str, db=Depends(get_db), user=Depends(current_user)):
    v = _readable_version(db, user, vid)
    file = db.get(StoredFile, v.file_id)
    name = (
        db.scalar(select(UploadTask.filename).where(UploadTask.version_id == vid))
        or db.get(Document, v.document_id).title
    )
    key = file.object_key

    def chunks():
        with storage.stream(key) as f:
            yield from iter(lambda: f.read(256 * 1024), b"")

    return StreamingResponse(
        chunks(),
        media_type="application/octet-stream",
        headers={
            "Content-Disposition": "attachment; filename*=UTF-8''" + quote(name, safe=""),
            "Content-Length": str(file.size),
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


class FactEdit(BaseModel):
    id: str
    cell_addr: str
    metric: str = Field(min_length=1, max_length=500)
    region: str = Field(default="", max_length=500)
    sku: str = Field(default="", max_length=500)
    period: str = Field(default="", max_length=120)
    value: Decimal = Field(max_digits=30, decimal_places=8, allow_inf_nan=False)
    unit: str = Field(default="", max_length=100)
    role: Literal["detail", "total"]


class Review(BaseModel):
    facts: list[FactEdit]
    approved: Literal[True]


@router.get("/versions/{vid}/review")
def review(vid: str, db=Depends(get_db), user=Depends(current_user)):
    _readable_version(db, user, vid, "editor")
    result = []
    for table in db.scalars(
        select(SheetTable)
        .where(SheetTable.version_id == vid)
        .order_by(SheetTable.sheet_name, SheetTable.range_addr)
    ):
        facts = []
        for f in db.scalars(
            select(SheetFact).where(SheetFact.table_id == table.id).order_by(SheetFact.cell_addr)
        ):
            facts.append(
                {
                    "id": f.id,
                    "cell_addr": f.cell_addr,
                    "metric": f.metric,
                    "region": f.region,
                    "sku": f.sku,
                    "period": f.period,
                    "value": format(f.value, "f") if f.value is not None else None,
                    "unit": f.unit,
                    "role": f.role,
                    "formula": f.formula,
                    "raw_value": f.raw_value,
                }
            )
        result.append(
            {
                "id": table.id,
                "sheet_name": table.sheet_name,
                "range_addr": table.range_addr,
                "headers": table.headers,
                "issue": table.issue,
                "approved": table.approved,
                "facts": facts,
            }
        )
    return result


@router.put("/versions/{vid}/review/{table_id}")
def approve(
    vid: str,
    table_id: str,
    body: Review,
    db=Depends(get_db),
    user=Depends(current_user),
):
    v = _version(db, user, vid, "editor", True)
    ensure(v.status == "review", 409, "该版本不处于待复核状态")
    table = db.get(SheetTable, table_id)
    ensure(table and table.version_id == vid, 404, "表格不存在")
    records = {f.id: f for f in db.scalars(select(SheetFact).where(SheetFact.table_id == table.id))}
    ensure(
        len(records) == len(body.facts) and set(records) == {f.id for f in body.facts},
        422,
        "请提交完整、无重复的复核结果",
    )
    for edit in body.facts:
        f = records[edit.id]
        ensure(
            f.cell_addr == edit.cell_addr and edit.metric.strip(),
            422,
            "来源坐标不可更改，指标不能为空",
        )
        for k, value in edit.model_dump(exclude={"id", "cell_addr"}).items():
            setattr(f, k, value.strip() if isinstance(value, str) else value)
    table.approved = True
    db.flush()
    pending = db.scalar(
        select(SheetTable.id)
        .where(SheetTable.version_id == vid, SheetTable.approved.is_(False))
        .limit(1)
    )
    if not pending:
        prepare_index(db, v)
    status = v.status
    db.commit()
    return {"status": status}
