"""Durable jobs. A Kafka message wakes the worker; only the SQL lease grants ownership."""

import json
import logging
from datetime import timedelta
from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from sqlalchemy import func, select, update

from . import db as database
from .config import settings
from .ingest_parse import ParseError, parse
from .ingest_storage import original
from .models import (
    Document,
    DocumentChunk,
    DocumentVersion,
    IngestJob,
    OutboxEvent,
    SheetFact,
    SheetTable,
    StoredFile,
    UploadTask,
    utcnow,
)

log = logging.getLogger(__name__)


def locked(db, model, id):
    if db.get_bind().dialect.name == "sqlite":
        db.execute(update(model).where(model.id == id).values(id=model.id))
    return db.scalar(
        select(model)
        .where(model.id == id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def enqueue(db, version, stage, delay=0, reset=True):
    job = db.scalar(select(IngestJob).where(IngestJob.version_id == version.id))
    if not job:
        job = IngestJob(version_id=version.id)
        db.add(job)
    if reset:
        job.attempt = 0
        job.error = version.error = None
    job.status = version.status = "queued"
    job.stage = stage
    job.next_run_at = utcnow() + timedelta(seconds=delay)
    job.claim_token = job.lease_until = None
    db.flush()
    db.add(
        OutboxEvent(
            job_id=job.id,
            status="pending",
            available_at=job.next_run_at,
            payload={"job_id": job.id, "version_id": version.id, "stage": stage},
        )
    )
    return job


@lru_cache(maxsize=1)
def _producer(bootstrap):
    from kafka import KafkaProducer

    return KafkaProducer(bootstrap_servers=bootstrap, acks="all", max_block_ms=5000)


@lru_cache(maxsize=1)
def _consumer(bootstrap, topic):
    from kafka import KafkaConsumer

    return KafkaConsumer(
        topic,
        bootstrap_servers=bootstrap,
        group_id=topic + "-workers",
        enable_auto_commit=False,
        auto_offset_reset="earliest",
        max_poll_interval_ms=3600000,
    )


def relay_once():
    """Dispatch one event. Safe to run separately, or alongside consumer on a single host."""
    with database.SessionLocal.begin() as db:
        event = db.scalar(
            select(OutboxEvent)
            .where(OutboxEvent.status == "pending", OutboxEvent.available_at <= utcnow())
            .order_by(OutboxEvent.available_at)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not event:
            return False
        event.attempt += 1
        if settings.kafka_bootstrap:
            try:
                data = json.dumps(dict(event.payload, event_id=event.id)).encode()
                key = event.payload["version_id"].encode()
                _producer(settings.kafka_bootstrap).send(
                    settings.kafka_topic, value=data, key=key
                ).get(timeout=10)
            except Exception as exc:  # noqa: BLE001 - retain outbox on any broker error
                event.error = type(exc).__name__
                event.available_at = utcnow() + timedelta(
                    seconds=min(120, 2 ** min(event.attempt, 7))
                )
                log.warning("事件 %s 投递失败，将自动重试 (%s)", event.id, event.error)
                return False
        event.status = "sent" if settings.kafka_bootstrap else "local"
        event.sent_at = utcnow()
        event.error = None
        return True


def _recover():
    with database.SessionLocal.begin() as db:
        expired = db.scalar(
            select(IngestJob.id)
            .where(IngestJob.status == "processing", IngestJob.lease_until <= utcnow())
            .limit(1)
        )
        if not expired:
            if settings.kafka_bootstrap:
                _redeliver_lost(db)
            return
        job = locked(db, IngestJob, expired)
        if job.status == "processing" and job.lease_until and job.lease_until <= utcnow():
            _fail(db, job, "处理进程中断或超时，可重试。", True)


def _redeliver_lost(db):
    # A worker may have been offline longer than Kafka retention, or the
    # deployment may have switched from SQL polling to Kafka with jobs queued.
    since = utcnow() - timedelta(minutes=15)
    recent = (
        select(OutboxEvent.id)
        .where(
            OutboxEvent.job_id == IngestJob.id,
            (OutboxEvent.status == "pending")
            | ((OutboxEvent.status == "sent") & (OutboxEvent.sent_at > since)),
        )
        .exists()
    )
    job = db.scalar(
        select(IngestJob)
        .where(IngestJob.status == "queued", IngestJob.next_run_at <= utcnow(), ~recent)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if job:
        enqueue(db, db.get(DocumentVersion, job.version_id), job.stage, reset=False)


def _claim(job_id=None):
    with database.SessionLocal.begin() as db:
        if job_id is None:
            job_id = db.scalar(
                select(IngestJob.id)
                .where(IngestJob.status == "queued", IngestJob.next_run_at <= utcnow())
                .order_by(IngestJob.next_run_at)
                .limit(1)
                .with_for_update(skip_locked=True)
            )
        if not job_id:
            return
        job = locked(db, IngestJob, job_id)
        if not job or job.status != "queued" or job.next_run_at > utcnow():
            return
        version = db.get(DocumentVersion, job.version_id)
        if version.status != "queued":
            return
        version.status = job.status = "processing"
        version.error = job.error = None
        job.attempt += 1
        job.claim_token = uuid4().hex
        job.lease_until = utcnow() + timedelta(minutes=30)
        return job.id, job.claim_token, job.stage, job.version_id


def _fail(db, job, message, retry):
    version = db.get(DocumentVersion, job.version_id)
    job.error = version.error = message
    if retry and job.attempt < 3:
        enqueue(db, version, job.stage, delay=2**job.attempt, reset=False)
    else:
        version.status = job.status = "failed"
        job.claim_token = job.lease_until = None


def _save_parsed(db, version, parsed):
    # A parse result and its next stage are committed together. A retry never
    # appends to a half written result, and an indexing retry preserves fact IDs.
    db.add_all(
        DocumentChunk(
            version_id=version.id,
            chunk_no=i,
            kind=p.kind,
            content=p.content,
            locator=p.locator,
        )
        for i, p in enumerate(parsed.pieces, 1)
    )
    number = len(parsed.pieces)
    for t in parsed.tables:
        table = SheetTable(
            version_id=version.id,
            sheet_name=t.sheet_name,
            range_addr=t.range_addr,
            headers=t.headers,
            issue=t.issue or None,
            approved=not t.issue,
        )
        db.add(table)
        db.flush()
        db.add_all(SheetFact(table_id=table.id, **f) for f in t.facts)
        for p in t.rows:
            number += 1
            db.add(
                DocumentChunk(
                    version_id=version.id,
                    chunk_no=number,
                    table_id=table.id,
                    content=p.content,
                    locator=p.locator,
                    kind=p.kind,
                )
            )
    db.flush()


def prepare_index(db, version):
    """Build summaries only after review so the search text matches corrected facts."""
    n = (
        db.scalar(
            select(func.max(DocumentChunk.chunk_no)).where(DocumentChunk.version_id == version.id)
        )
        or 0
    )
    for table in db.scalars(
        select(SheetTable).where(SheetTable.version_id == version.id).order_by(SheetTable.id)
    ):
        if not table.approved:
            raise ValueError("待复核的表不能建立索引")
        metrics = set()
        periods = set()
        for f in db.scalars(
            select(SheetFact).where(SheetFact.table_id == table.id).order_by(SheetFact.cell_addr)
        ):
            n += 1
            metrics.add(f.metric)
            if f.period:
                periods.add(f.period)
            val = format(f.value, "f")
            if "." in val:
                val = val.rstrip("0").rstrip(".")
            extra = " ".join(
                f"{key}={value}"
                for key, value in (f.dimensions or {}).items()
                if key != "原列"
                and value not in (f.region, f.sku, f.period)
                and key
                not in (
                    "地区",
                    "区域",
                    "大区",
                    "省",
                    "省份",
                    "城市",
                    "月份",
                    "日期",
                    "年份",
                    "单位",
                )
                and not key.upper().startswith("SKU")
            )
            desc = " ".join(
                x
                for x in (
                    table.sheet_name,
                    f.region,
                    f.sku,
                    f.period,
                    f.metric,
                    val + f.unit,
                    extra[:500],
                    "合计" if f.role == "total" else "",
                )
                if x
            )
            db.add(
                DocumentChunk(
                    version_id=version.id,
                    chunk_no=n,
                    kind="table_row",
                    table_id=table.id,
                    locator=f"{table.sheet_name}!{f.cell_addr}",
                    content=desc,
                )
            )
        n += 1
        summary = f"{table.sheet_name} {' / '.join(table.headers)} {' '.join(sorted(metrics))}"
        if periods:
            summary += f" 期间 {min(periods)} 至 {max(periods)}"
        db.add(
            DocumentChunk(
                version_id=version.id,
                chunk_no=n,
                kind="table_summary",
                table_id=table.id,
                locator=f"{table.sheet_name}!{table.range_addr}",
                content=summary[:1800],
            )
        )
    db.flush()
    enqueue(db, version, "index")


def _publish_sample(db, version):
    # Serialize with manual publication. A newer release made while this job
    # was delayed (even one since withdrawn) takes precedence over the sample.
    locked(db, Document, version.document_id)
    released = db.scalar(
        select(DocumentVersion.id)
        .where(
            DocumentVersion.document_id == version.document_id,
            DocumentVersion.published_at.is_not(None),
        )
        .limit(1)
    )
    if not released:
        version.valid_from = version.published_at = utcnow()
        version.status = "published"


def _run(job_id, token, stage, vid):
    try:
        if stage == "parse":
            with database.SessionLocal() as db:
                version = db.get(DocumentVersion, vid)
                key = db.get(StoredFile, version.file_id).object_key
                name = db.scalar(select(UploadTask.filename).where(UploadTask.version_id == vid))
                name = name or db.get(Document, version.document_id).title
            with original(key) as path:
                result = parse(path, Path(name).suffix.lower())
        elif stage == "index":
            from .rag import index_version

            with database.SessionLocal.begin() as db:
                index_version(db, vid)
        else:
            raise ValueError("未知阶段")
        with database.SessionLocal.begin() as db:
            job = locked(db, IngestJob, job_id)
            if job.claim_token != token:
                return
            version = db.get(DocumentVersion, vid)
            job.claim_token = job.lease_until = None
            if stage == "parse":
                _save_parsed(db, version, result)
                if any(t.issue for t in result.tables):
                    version.status = job.status = "review"
                else:
                    prepare_index(db, version)
            else:
                version.status = "ready"
                if job.auto_publish:
                    _publish_sample(db, version)
                job.status = "done"
    except Exception as exc:  # noqa: BLE001 - record failures at the job boundary
        log.warning("入库 %s %s 失败 (%s)", vid, stage, type(exc).__name__)
        detail = (
            "解析失败，请确认文件格式、内容和编码。"
            if stage == "parse"
            else "索引失败，请检查检索服务、模型配置和网络。"
        )
        if isinstance(exc, ParseError):
            detail = str(exc)
        else:
            detail += f" ({type(exc).__name__})"
        with database.SessionLocal.begin() as db:
            job = locked(db, IngestJob, job_id)
            if job.claim_token == token:
                _fail(db, job, detail, not isinstance(exc, ParseError))


def worker_once():
    _recover()
    dispatched = relay_once()
    if not settings.kafka_bootstrap:
        claim = _claim()
    else:
        consumer = _consumer(settings.kafka_bootstrap, settings.kafka_topic)
        records = consumer.poll(timeout_ms=300, max_records=1)
        if not records:
            return dispatched
        message = next(iter(records.values()))[0]
        try:
            payload = json.loads(message.value)
            job_id = payload["job_id"]
            if not isinstance(job_id, str):
                raise TypeError("invalid job")
        except (KeyError, ValueError, TypeError):
            log.warning("跳过无法识别的入库事件")
            consumer.commit()
            return True
        claim = _claim(job_id)
        # After durable claim the watchdog can recover a dead consumer. Commit
        # only the record actually claimed (poll above is deliberately bounded).
        consumer.commit()
    if claim:
        _run(*claim)
    return bool(claim) or dispatched
