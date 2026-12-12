"""Authenticated search, conversation history and one-question WebSocket sessions."""

import asyncio
import logging
import re
from contextlib import aclosing, suppress
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from time import monotonic, perf_counter

from fastapi import APIRouter, Depends, HTTPException, Response, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import insert, select
from sqlalchemy.exc import IntegrityError

from .auth import accessible_kbs, current_user, require_kb, user_from_token
from .config import settings as cfg
from .db import SessionLocal, get_db
from .models import AnswerCitation as Citation
from .models import ChatMessage as Message
from .models import ChatSession as Session
from .models import CitationFact, Document, KnowledgeBase, QaRun, RetrievalHit
from .models import DocumentVersion as Version
from .rag_facts import facts_answer, followup_question
from .rag_search import (
    RetrievalTrace,
    elapsed,
    index_version,
    search,
    visible_versions,
)
from .rag_stream import references, stream, verified

__all__ = ["index_version", "router"]
router = APIRouter()
db_dependency = Depends(get_db)
user_dependency = Depends(current_user)
log = logging.getLogger(__name__)


class Question(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    kb_id: str = Field(min_length=1, max_length=64)
    question: str = Field(min_length=1, max_length=2000)
    as_of: datetime | None = None


class Ask(Question):
    token: str = Field(min_length=1, max_length=4096)
    session_id: str | None = Field(default=None, max_length=64)
    request_key: str = Field(min_length=1, max_length=128)


class SearchTest(Question):
    previous_question: str | None = Field(default=None, min_length=1, max_length=2000)


@router.post("/search")
def debug(body: Question, db=db_dependency, user=user_dependency):
    require_kb(db, user, body.kb_id)
    result = search(db, body.kb_id, body.question, body.as_of)
    db.expire_all()
    require_kb(db, user, body.kb_id)
    visible = visible_versions(db, body.kb_id, body.as_of)
    return [h for h in result if h["version_id"] in visible]


@router.post("/search/trace")
def debug_trace(body: SearchTest, response: Response, db=db_dependency, user=user_dependency):
    """Run the document path without creating a chat, calling the answer model or saving input."""
    require_kb(db, user, body.kb_id)
    trace = RetrievalTrace()
    query = retrieval_question(
        [body.previous_question] if body.previous_question else [], body.question, trace
    )
    notes = []
    hits = search(db, body.kb_id, query, body.as_of, notes, trace=trace)
    db.expire_all()
    require_kb(db, user, body.kb_id)
    visible = visible_versions(db, body.kb_id, body.as_of)
    if any(hit["version_id"] not in visible for hit in hits):
        raise HTTPException(409, "检索期间文档版本发生变化，请重新检索。")
    response.headers["Cache-Control"] = "private, no-store"
    return {
        "hits": hits,
        "trace": trace.report(),
        "notes": notes,
        "query": query,
        "keyword_query": trace.keyword_query,
        "terms": trace.keywords,
    }


@router.get("/sessions")
def sessions(db=db_dependency, user=user_dependency):
    allowed = accessible_kbs(user).with_only_columns(KnowledgeBase.id, maintain_column_froms=True)
    q = select(Session).where(Session.user_id == user.id, Session.kb_id.in_(allowed))
    return [
        {
            "id": s.id,
            "kb_id": s.kb_id,
            "title": s.title,
            "created_at": s.created_at.isoformat() + "Z",
        }
        for s in db.scalars(q.order_by(Session.created_at.desc()))
    ]


def public(c):
    return {k: c[k] for k in ("ordinal", "title", "version_id", "locator", "excerpt")}


def transcript(db, session_id, kb_id, only=None):
    q = select(Message).where(Message.session_id == session_id)
    if only:
        q = q.where(Message.id == only)
    rows = db.scalars(q.order_by(Message.created_at, Message.id)).all()
    if not rows:
        return []
    ids = [r.id for r in rows]
    cited = {}
    for c, title in db.execute(
        select(Citation, Document.title)
        .join(Version, Version.id == Citation.version_id)
        .join(Document, Document.id == Version.document_id)
        .where(Citation.message_id.in_(ids))
        .order_by(Citation.ordinal)
    ):
        cited.setdefault(c.message_id, []).append(
            {
                "ordinal": c.ordinal,
                "title": title,
                "version_id": c.version_id,
                "locator": c.locator,
                "excerpt": c.excerpt,
            }
        )
    visible = set(
        db.scalars(
            select(Version.id)
            .join(Document)
            .where(Document.kb_id == kb_id, Version.status == "published")
        )
    )
    runs = {r.answer_id: r for r in db.scalars(select(QaRun).where(QaRun.answer_id.in_(ids)))}
    result = []
    for msg in rows:
        refs = cited.get(msg.id, [])
        run = runs.get(msg.id)
        sources = set(run.detail.get("version_ids", [])) if run else set()
        denied = not (sources | {c["version_id"] for c in refs}) <= visible
        result.append(
            {
                "id": msg.id,
                **({"run_id": run.id} if run and not denied else {}),
                "role": msg.role,
                "content": "来源已撤回，历史回答不可用。" if denied else msg.content,
                "status": "hidden" if denied else msg.status,
                "citations": [] if denied else refs,
            }
        )
    return result


@router.get("/sessions/{session_id}/messages")
def messages(session_id: str, db=db_dependency, user=user_dependency):
    s = db.get(Session, session_id)
    if not s or s.user_id != user.id:
        raise HTTPException(404, "会话不存在")
    require_kb(db, user, s.kb_id)
    return transcript(db, s.id, s.kb_id)


@dataclass
class Turn:
    ask: Ask
    started: float = field(default_factory=monotonic)
    session_id: str = ""
    run_id: str = ""
    history: list = field(default_factory=list)
    hits: list = field(default_factory=list)
    evidence: list = field(default_factory=list)
    citations: list = field(default_factory=list)
    detail: dict = field(default_factory=dict)
    route: str = "document"
    content: str = ""
    status: str = "ERROR"


def authorize(db, ask):
    user = user_from_token(db, ask.token)
    require_kb(db, user, ask.kb_id)
    return user


def begin(turn):
    ask = turn.ask
    with SessionLocal() as db:
        user = authorize(db, ask)
        existing = db.scalar(
            select(QaRun).where(QaRun.user_id == user.id, QaRun.request_key == ask.request_key)
        )
        if existing:
            q = db.get(Message, existing.question_id)
            session = db.get(Session, q.session_id)
            if (
                session.kb_id != ask.kb_id
                or session.user_id != user.id
                or q.content != ask.question
                or (ask.session_id and session.id != ask.session_id)
                or existing.detail.get("as_of") != (ask.as_of.isoformat() if ask.as_of else None)
            ):
                raise HTTPException(409, "该请求编号已用于其他问题")
            turn.session_id = session.id
            if existing.status == "running":
                raise HTTPException(409, "该问题仍在处理中，请查看会话记录")
            saved = transcript(db, session.id, session.kb_id, existing.answer_id)[0]
            return {
                "type": saved["status"].upper()
                if saved["status"] in ("done", "fallback")
                else "ERROR",
                "content": saved["content"],
                "citations": saved["citations"],
                **({"run_id": saved["run_id"]} if "run_id" in saved else {}),
            }
        if ask.session_id:
            session = db.get(Session, ask.session_id)
            if not session or session.user_id != user.id or session.kb_id != ask.kb_id:
                raise HTTPException(404, "会话不存在或不属于当前知识库")
            turn.history = list(
                reversed(
                    db.scalars(
                        select(Message.content)
                        .join(QaRun, QaRun.question_id == Message.id)
                        .where(
                            Message.session_id == session.id,
                            Message.role == "user",
                            QaRun.status.in_(("done", "fallback")),
                        )
                        .order_by(Message.created_at.desc(), Message.id.desc())
                        .limit(3)
                    ).all()
                )
            )
        else:
            session = Session(kb_id=ask.kb_id, user_id=user.id, title=ask.question[:48])
            db.add(session)
            db.flush()
        turn.session_id = session.id
        now = datetime.now(UTC).replace(tzinfo=None)
        q = Message(
            session_id=session.id, role="user", content=ask.question, status="done", created_at=now
        )
        answer = Message(
            session_id=session.id,
            role="assistant",
            content="",
            status="running",
            created_at=now + timedelta(microseconds=1),
        )
        db.add_all([q, answer])
        db.flush()
        turn.detail = {
            "as_of": ask.as_of.isoformat() if ask.as_of else None,
            "usage": {},
            "notes": [],
        }
        run = QaRun(
            user_id=user.id,
            question_id=q.id,
            answer_id=answer.id,
            request_key=ask.request_key,
            status="running",
            route="pending",
            detail=turn.detail,
        )
        db.add(run)
        try:
            db.commit()
        except IntegrityError as e:
            raise HTTPException(409, "该请求已被接收，请查看会话记录") from e
        turn.run_id = run.id


def retrieval_question(history, question, trace=None):
    # Walk back to the last standalone question, then apply replacements in order.
    started = perf_counter()
    chain = [question]
    for previous in reversed(history):
        if not re.search(r"^(那|它|这款|还有|刚才|这个|该商品)|呢[？?]?$", chain[-1]):
            break
        chain.append(previous)
    query = chain.pop()
    for followup in reversed(chain):
        query = followup_question(query, followup)
    if trace is not None:
        trace.followup = query != question
        trace.followup_ms = elapsed(started)
    return query


def prepare(turn):
    ask = turn.ask
    trace = RetrievalTrace()
    query = retrieval_question(turn.history, ask.question, trace)
    with SessionLocal() as db:
        authorize(db, ask)
        facts = facts_answer(db, ask.kb_id, query, ask.as_of)
        if facts:
            return "facts", facts["content"], facts["citations"], [], {"plan": facts["plan"]}
        notes = []
        hits = search(db, ask.kb_id, query, ask.as_of, notes, trace=trace)
        evidence = [
            {
                "ordinal": i,
                "title": h["title"],
                "version_id": h["version_id"],
                "locator": h["locator"],
                "chunk_id": h["chunk_id"],
                "source": h["content"][:3000],
                "excerpt": h["content"][:500],
            }
            for i, h in enumerate((h for h in hits if h["in_context"]), 1)
        ]
        return "document", "", evidence, hits, {"notes": notes, "retrieval": trace.report()}


def validate_sources(db, turn):
    authorize(db, turn.ask)
    visible = visible_versions(db, turn.ask.kb_id, turn.ask.as_of)
    if not set(turn.detail.get("version_ids", [])) <= visible.keys():
        raise HTTPException(403, "资料权限或适用版本已变化，请重新提问。")


def recheck(turn):
    with SessionLocal() as db:
        validate_sources(db, turn)


def finish(turn):
    with SessionLocal() as db:
        run = db.get(QaRun, turn.run_id)
        allowed = True
        try:
            validate_sources(db, turn)
        except HTTPException:
            allowed = False
            turn.status, turn.content, turn.citations = (
                "ERROR",
                "资料或权限已变化，请重新登录后再试。",
                [],
            )
        answer = db.get(Message, run.answer_id)
        answer.content = turn.content
        run.status = answer.status = turn.status.lower()
        run.route = turn.route
        run.detail = {**turn.detail, "elapsed_ms": round((monotonic() - turn.started) * 1000)}
        for hit in turn.hits:
            db.add(
                RetrievalHit(
                    run_id=run.id,
                    **{
                        key: hit[key]
                        for key in (
                            "chunk_id",
                            "bm25_rank",
                            "vector_rank",
                            "rrf_score",
                            "rerank_score",
                            "in_context",
                        )
                    },
                )
            )
        for e in turn.citations:
            row = Citation(
                message_id=answer.id,
                ordinal=e["ordinal"],
                version_id=e["version_id"],
                locator=e["locator"],
                excerpt=e["excerpt"],
                chunk_id=e.get("chunk_id"),
                table_id=e.get("table_id"),
            )
            db.add(row)
            db.flush()
            if e.get("fact_ids"):
                db.execute(
                    insert(CitationFact),
                    [{"citation_id": row.id, "fact_id": fid} for fid in e["fact_ids"]],
                )
        db.commit()
    return {
        "type": turn.status,
        **({"run_id": turn.run_id} if allowed else {}),
        "content": turn.content,
        "citations": [public(e) for e in turn.citations],
    }


async def send(ws, event):
    await asyncio.wait_for(ws.send_json(event), 10)


async def generate(ws, turn):
    turn.route, answer, turn.evidence, turn.hits, detail = await asyncio.to_thread(prepare, turn)
    turn.detail.update(detail)
    turn.detail["version_ids"] = sorted({e["version_id"] for e in turn.evidence})
    turn.detail["retrieval_ms"] = round((monotonic() - turn.started) * 1000)
    await asyncio.to_thread(recheck, turn)
    if turn.route == "facts":
        turn.content, turn.citations, turn.status = answer, turn.evidence, "DONE"
    elif not turn.evidence:
        turn.content = "在当前知识库和适用日期内没有找到足够依据。请补充商品型号、规则名称或日期，或确认相关文档已发布。"
        turn.status = "DONE"
    elif not cfg.api_key or not cfg.llm_model:
        turn.status, turn.citations = "FALLBACK", turn.evidence
        turn.content = references(turn.evidence, "当前为原文检索模式，未启用云端生成。")
    else:
        turn.detail.update(model=cfg.llm_model, prompt_version=1)
        last_check = monotonic()
        try:
            output = stream(turn.ask.question, turn.history, turn.evidence, turn.detail["usage"])
            async with aclosing(output):
                async for text in output:
                    if monotonic() - last_check >= 2:
                        await asyncio.to_thread(recheck, turn)
                        last_check = monotonic()
                    turn.detail.setdefault(
                        "first_token_ms", round((monotonic() - turn.started) * 1000)
                    )
                    turn.content += text
                    await send(ws, {"type": "TOKEN", "text": text})
            turn.citations = verified(turn.content, turn.evidence)
            if (
                turn.citations
                or turn.content.strip().startswith("依据不足")
                and not re.search(r"\[\d+\]", turn.content)
            ):
                turn.status = "DONE"
            else:
                turn.status, turn.citations = "FALLBACK", turn.evidence
                turn.content = references(turn.evidence, "生成结果缺少可核对的引用，已切换为原文。")
        except (WebSocketDisconnect, HTTPException):
            raise
        except Exception as e:  # noqa: BLE001 - isolate provider failures without logging request bodies
            turn.detail["generation_error"] = type(e).__name__
            turn.status, turn.citations = "FALLBACK", turn.evidence
            reason = "生成中断，已丢弃未完成的回答。" if turn.content else "云端生成暂时不可用。"
            turn.content = references(turn.evidence, reason)
        if turn.detail["notes"]:
            turn.content += "\n\n" + "。".join(turn.detail["notes"]) + "。"
        return
    # Deterministic responses are already available, send a single draft and a terminal snapshot.
    await send(ws, {"type": "TOKEN", "text": turn.content})


async def watch(ws):
    while True:
        data = await ws.receive_json()
        if data.get("type") == "CANCEL":
            return


@router.websocket("/chat")
async def chat(ws: WebSocket):
    await ws.accept()
    turn = None
    tasks = []
    terminal = None
    try:
        turn = Turn(Ask.model_validate(await asyncio.wait_for(ws.receive_json(), 15)))
        terminal = await asyncio.to_thread(begin, turn)
        await send(ws, {"type": "START", "session_id": turn.session_id})
        if terminal is None:
            job = asyncio.create_task(generate(ws, turn))
            listener = asyncio.create_task(watch(ws))
            tasks = [job, listener]
            done, _ = await asyncio.wait(tasks, timeout=120, return_when=asyncio.FIRST_COMPLETED)
            if job in done:
                await job
            elif listener in done:
                await listener
                raise HTTPException(409, "已停止生成。")
            else:
                raise HTTPException(504, "本次问答已超时，请重试。")
    except (HTTPException, ValidationError, ValueError, TimeoutError, WebSocketDisconnect) as e:
        message = (
            e.detail
            if isinstance(e, HTTPException)
            else (
                "连接中断，回答未完成。"
                if isinstance(e, WebSocketDisconnect)
                else "提问参数不完整或连接超时。"
            )
        )
        terminal = {"type": "ERROR", "content": message, "citations": []}
    except Exception as e:  # noqa: BLE001 - WS boundary must emit one safe terminal event
        log.warning("Question failed (%s)", type(e).__name__)
        terminal = {"type": "ERROR", "content": "问答处理失败，请稍后重试。", "citations": []}
    finally:
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if turn and turn.run_id:
            if terminal or turn.status == "ERROR":
                turn.status, turn.citations = "ERROR", []
                turn.content = terminal["content"] if terminal else "回答未完成。"
            try:
                terminal = await asyncio.to_thread(finish, turn)
            except Exception as e:  # noqa: BLE001 - do not claim success after failed persistence
                log.warning("Answer persistence failed (%s)", type(e).__name__)
                terminal = {
                    "type": "ERROR",
                    "content": "未能保存本次回答，请重试。",
                    "citations": [],
                }
        with suppress(WebSocketDisconnect, RuntimeError, OSError, TimeoutError):
            if terminal:
                await send(ws, terminal)
            await ws.close()
