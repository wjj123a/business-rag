"""Storefront guide with owner-scoped history and revocation-aware SSE/NDJSON streaming."""

import asyncio
import hashlib
import inspect
import json
import logging
import threading
from collections import defaultdict, deque
from dataclasses import dataclass
from datetime import UTC, timedelta
from time import monotonic
from uuid import UUID

import httpx
from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from starlette.concurrency import run_in_threadpool

from . import (
    agent_context,
    agent_provider,
    agent_runtime,
    agent_store,
    auth,
    commerce,
    db,
    eval_settings,
    eval_trace,
    knowledge_loop,
    tickets,
)
from . import guide_evidence as evidence
from . import guide_model as model
from .models import CustomerSession as Session
from .models import CustomerTurn as Turn
from .models import utcnow
from .rag_stream import IncompleteStream
from .ticket_safety import safe_query

router = APIRouter(prefix="/store/{code}/guide")
log = logging.getLogger(__name__)
attempts = defaultdict(deque)
slots = threading.BoundedSemaphore(4)
EMPTY = {"sources": [], "products": [], "media": [], "comparison": None}
PRIVATE = "相关商品或公开资料已变更，本条回答已隐藏。请重新提问以获取最新信息。"


class Ask(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=1, max_length=500)
    session_id: str | None = Field(None, max_length=64)
    product_id: str | None = Field(None, max_length=64)
    request_key: UUID


@dataclass(frozen=True)
class Owner:
    shop: str
    key: str
    customer: str | None


def owner(
    request: Request,
    shop=Depends(commerce.public_shop),
    cred=Depends(auth.bearer),
    guest: str | None = Header(None, alias="X-Guest-ID"),
    session=Depends(db.get_db),
):
    if cred or request.headers.get("authorization"):
        user = commerce.customer(shop, cred, session)
        result = Owner(shop.id, "c:" + user.id, user.id)
    else:
        try:
            key = UUID(guest or "")
            if key.version != 4:
                raise ValueError
        except ValueError:
            raise HTTPException(401, "请重新打开客服或登录商城") from None
        result = Owner(shop.id, "g:" + hashlib.sha256(key.bytes).hexdigest(), None)
    # The streaming response must not pin a connection during retrieval or generation.
    session.rollback()
    return result


def owned(who):
    return select(Session).filter_by(shop_id=who.shop, owner_key=who.key)


def get_session(conn, who, sid):
    row = conn.scalar(owned(who).where(Session.id == sid))
    if not row:
        raise HTTPException(404, "会话不存在")
    return row


def turns(sid):
    return (
        select(Turn)
        .where(Turn.session_id == sid, Turn.mode != "pending")
        .order_by(Turn.created_at.desc(), Turn.id.desc())
    )


def render(t, pool, extra=None):
    view = EMPTY if t.mode == "agent" and not t.evidence else evidence.restore(pool, t.evidence)
    visible = view is not None
    if not visible and extra:
        extra = {k: v for k, v in extra.items() if k not in ("orders", "action")}
    return dict(
        id=t.id,
        question=t.question,
        created_at=t.created_at.replace(tzinfo=UTC).isoformat(),
        mode=t.mode if visible else "withdrawn",
        answer=t.answer if visible else PRIVATE,
        **(view or EMPTY),
        **(extra or {}),
    )


@router.get("/sessions")
def sessions(who=Depends(owner)):
    with db.SessionLocal() as conn:
        return [
            {"id": s.id, "title": s.title, "updated_at": s.updated_at.replace(tzinfo=UTC)}
            for s in conn.scalars(
                owned(who)
                .where(
                    select(Turn.id)
                    .where(Turn.session_id == Session.id, Turn.mode != "pending")
                    .exists()
                )
                .order_by(Session.updated_at.desc())
                .limit(50)
            )
        ]


@router.get("/sessions/{sid}")
def history(sid: str, who=Depends(owner)):
    with db.SessionLocal() as conn:
        get_session(conn, who, sid)
        pool = evidence.inventory(conn, who.shop)
        items = conn.scalars(turns(sid).limit(80)).all()
        extra = agent_store.extras(conn, items, who)
        return [render(t, pool, extra.get(t.id)) for t in reversed(items)]


def begin(who, data):
    with db.SessionLocal.begin() as conn:
        prior = conn.scalar(
            select(Turn)
            .filter_by(shop_id=who.shop, owner_key=who.key, request_key=str(data.request_key))
            .with_for_update()
        )
        if prior:
            if (
                prior.question != data.question
                or prior.current_id != data.product_id
                or (data.session_id and data.session_id != prior.session_id)
            ):
                raise HTTPException(409, "请求内容已变化，请重新提问")
            if prior.mode != "pending":
                return (
                    prior.id,
                    prior.session_id,
                    render(
                        prior,
                        evidence.inventory(conn, who.shop),
                        agent_store.extras(conn, [prior], who).get(prior.id),
                    ),
                )
            if utcnow() - prior.created_at < timedelta(minutes=3):
                raise HTTPException(409, "正在处理，请稍后刷新会话")
            conn.delete(prior)
            conn.flush()
        if data.session_id:
            s = get_session(conn, who, data.session_id)
        else:
            s = Session(
                shop_id=who.shop,
                customer_id=who.customer,
                owner_key=who.key,
                title=data.question[:44],
            )
            conn.add(s)
            conn.flush()
        if data.product_id and not commerce.catalog(conn, who.shop, ids=[data.product_id]):
            raise HTTPException(404, "当前商品已下架或不存在，请返回商城重新选择")
        t = Turn(
            session_id=s.id,
            shop_id=who.shop,
            owner_key=who.key,
            question=data.question,
            current_id=data.product_id,
            request_key=str(data.request_key),
        )
        conn.add(t)
        conn.flush()
        return t.id, s.id, None


def fresh(who, refs):
    with db.SessionLocal() as conn:
        return evidence.restore(evidence.inventory(conn, who.shop), refs) is not None


def active_style(shop):
    with db.SessionLocal() as conn:
        return eval_settings.active_prompt(conn, shop)


def finish(who, tid, refs, text, mode, metrics, timeline, outcome=None):
    save = timeline.begin("复核权限与保存")
    with db.SessionLocal.begin() as conn:
        t = conn.get(Turn, tid)
        if not t or t.owner_key != who.key or t.shop_id != who.shop:
            raise ValueError("missing request")
        needs_evidence = not outcome or bool(refs)
        pool = evidence.inventory(conn, who.shop) if needs_evidence else {}
        if needs_evidence and evidence.restore(pool, refs) is None:
            # Do not resurrect a draft that lost its grant while generation was running.
            refs, text, mode = {}, PRIVATE, "withdrawn"
        t.answer, t.evidence, t.mode = text, refs, mode
        get_session(conn, who, t.session_id).updated_at = utcnow()
        if outcome:
            run = agent_store.record(
                conn,
                t,
                who,
                outcome.status,
                0,
                outcome.usage,
                outcome.trace,
                outcome.context,
                outcome.preview,
            )
        else:
            steps = [
                {
                    "name": "公开资料检索",
                    "status": "ok" if mode not in ("unknown", "withdrawn") else mode,
                    "ms": metrics.get("retrieval_ms", 0),
                    "detail": "命中已审核工单问答，直接引用当前版本"
                    if metrics.get("reviewed_match")
                    else "按店铺、授权和上架状态筛选",
                }
            ]
            if metrics.get("model"):
                steps.append(
                    {
                        "name": "导购回答",
                        "status": mode,
                        "ms": metrics.get("generation_ms", 0),
                        "detail": "核对公开引用与价格",
                    }
                )
            run = agent_store.record(conn, t, who, mode, 0, metrics["usage"], steps)
        tickets.automatic(conn, t, outcome)
        knowledge_loop.record_hits(conn, t, pool)
        result = render(t, pool, agent_store.extras(conn, [t], who).get(t.id))
        timeline.end(save)
        t.metrics = timeline.finish(metrics, run.status)
        run.total_ms = result["trace"]["total_ms"] = t.metrics["total_ms"]
        return result


def abandon(tid):
    with db.SessionLocal.begin() as conn:
        t = conn.get(Turn, tid)
        if t and t.mode == "pending":
            conn.delete(t)


def wants_sse(accept):
    for part in accept.lower().split(","):
        media, *params = part.split(";")
        if media.strip() != "text/event-stream":
            continue
        q = next((p.partition("=")[2] for p in params if p.strip().startswith("q=")), "1")
        try:
            return 0 < float(q) <= 1
        except ValueError:
            return False
    return False


async def generate(who, data, tid, sid, replay, started, sse=False):
    def event(kind, **kw):
        line = json.dumps(dict(type=kind, **kw), ensure_ascii=False)
        return f"data: {line}\n\n" if sse else line + "\n"

    # If the final frame is lost, the client can match just this turn in its own history.
    start = event("start", session_id=sid, turn_id=tid) if sse else event("start", session_id=sid)
    if replay is not None:
        yield start
        yield event("done", turn=replay)
        return
    complete = False
    timeline = eval_trace.Timeline(started)
    try:
        yield start
        with timeline.span("读取店铺与会话上下文"):
            context = await run_in_threadpool(agent_context.load, who, sid, data.product_id)
        if agent_runtime.should_handle(data.question, context):
            yield event("progress", text="正在核对本店信息与操作权限")
            context.pop("pool")
            with timeline.span("Agent 执行") as branch:
                # The loop has bounded rounds and calls. Only closed-vocabulary status
                # messages enter the queue, never planner output or tool arguments.
                updates = asyncio.Queue()

                def report(name, status, ms, round):
                    if status == "pending":
                        label = agent_store.LABELS.get(name, "工具")
                        updates.put_nowait(event("progress", text="正在处理 · " + label))
                    else:
                        public = agent_store.customer_step(name, status, ms, round)
                        updates.put_nowait(event("step", step=public))

                task = asyncio.create_task(
                    agent_runtime.run(
                        who,
                        data.question,
                        context,
                        tools=agent_store.extra_tools(data.question),
                        observe=timeline.agent_observer(branch["id"]),
                        report=report,
                    )
                )
                task.add_done_callback(lambda _: updates.put_nowait(None))
                try:
                    while (update := await updates.get()) is not None:
                        yield update
                    outcome = await task
                finally:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                branch["status"] = outcome.status
            with timeline.span("核对商品引用"):
                before = len(outcome.trace)
                refs = await run_in_threadpool(
                    agent_context.product_evidence, who, data.question, outcome
                )
            for item in outcome.trace[before:]:
                public = agent_store.customer_step(
                    item["name"], item["status"], item["ms"], item.get("round", 0)
                )
                yield event("step", step=public)
            metrics = {"usage": outcome.usage}
            if timeline.plans:
                metrics["model"] = agent_provider.ChatProvider().label
            turn = await run_in_threadpool(
                finish, who, tid, refs, outcome.text, "agent", metrics, timeline, outcome
            )
            complete = True
            yield event("done", turn=turn)
            return
        if sse:
            yield event("progress", text="正在查询本店公开资料")
        with timeline.span("公开资料检索") as retrieval:
            refs, view, metrics, questions = await run_in_threadpool(
                agent_context.public_context, data, context
            )
            retrieval["status"] = "ok" if view["sources"] else "unknown"
            retrieval["detail"] = (
                "已审核问答直接匹配"
                if metrics.get("reviewed_match")
                else f"公开依据 {len(view['sources'])} 条 · "
                f"向量{'已使用' if metrics.get('dense') else '未使用'} · "
                f"重排{'已使用' if metrics.get('reranked') else '未使用'}"
            )
        metrics.setdefault("retrieval_ms", retrieval["ms"])
        if sse:
            public = agent_store.customer_step(
                "公开资料检索", retrieval["status"], metrics["retrieval_ms"], 0
            )
            yield event("step", step=public)
        metrics.update(prompt=model.PROMPT_VERSION, intent=refs["intent"], usage={})
        mode = "fallback" if view["sources"] else "unknown"
        text = evidence.direct(view)
        if metrics.get("reviewed_match"):
            item = view["sources"][-1]
            text = f"{item['text']} [{item['ordinal']}]"
            metrics["answer_path"] = "reviewed"
        elif view["sources"] and model.reserve() and await run_in_threadpool(fresh, who, refs):
            with timeline.span("读取提示词版本"):
                style = await run_in_threadpool(active_style, who.shop)
            metrics.update(
                model=eval_trace.model_label(model.settings.llm_model),
                prompt_version=style["version"],
                stable_prefix=style["stable_prefix"],
            )
            if sse:
                yield event("progress", text="正在撰写回答并核对引用")
            generation = timeline.begin("导购生成与逐句校验")
            generation["detail"] = "稳定前缀" if style["stable_prefix"] else "问题前置"
            chunks = []
            try:
                body = model.payload(
                    data.question,
                    questions,
                    view,
                    refs["intent"],
                    context["preferences"],
                    prompt=style["body"],
                    stable_prefix=style["stable_prefix"],
                )
                async for piece in model.sentences(body, metrics["usage"], view):
                    if not await run_in_threadpool(fresh, who, refs):
                        raise ValueError("source expired")
                    if timeline.first is None:
                        timeline.first = monotonic()
                    chunks.append(piece)
                    yield event("delta", text=piece)
                if chunks:
                    text = "".join(chunks).strip()
                    mode = "model"
            except (
                httpx.HTTPError,
                TimeoutError,
                IncompleteStream,
                ValueError,
                TypeError,
                KeyError,
                IndexError,
            ) as exc:
                # Never expose provider messages or stale, unverified model drafts.
                metrics["fallback_reason"] = type(exc).__name__
                generation["detail"] += " · 回退至公开依据 · " + type(exc).__name__
                log.info("Storefront generation used sources instead (%s)", type(exc).__name__)
            generation["status"] = mode
            timeline.end(generation)
            metrics["generation_ms"] = round(generation["ms"])
        turn = await run_in_threadpool(finish, who, tid, refs, text, mode, metrics, timeline)
        complete = True
        yield event("done", turn=turn)
    except (
        SQLAlchemyError,
        HTTPException,
        OSError,
        ValueError,
        RuntimeError,
        TypeError,
        KeyError,
        IndexError,
    ) as exc:
        log.warning("Storefront guide failed (%s)", type(exc).__name__)
        await run_in_threadpool(abandon, tid)
        complete = True
        yield event("error", message="咨询暂时未完成，请重试。")
    finally:
        if not complete:
            await asyncio.shield(asyncio.to_thread(abandon, tid))


class GuideResponse(StreamingResponse):
    # A disconnect can occur before the generator is entered or while ASGI sends a chunk.
    # Release capacity at the response boundary even when the iterator never starts.
    def __init__(self, content, *, pending_id, **kwargs):
        super().__init__(content, **kwargs)
        self.pending_id = pending_id

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            slots.release()
            if (
                self.pending_id
                and inspect.getasyncgenstate(self.body_iterator) == inspect.AGEN_CREATED
            ):
                # aclose() alone never enters the finally block of an unstarted generator.
                await asyncio.shield(asyncio.to_thread(abandon, self.pending_id))
            await self.body_iterator.aclose()


@router.post("/ask")
def ask(data: Ask, request: Request, who=Depends(owner)):
    started = monotonic()
    if (
        not evidence.safe_question(data.question)
        or not safe_query(data.question)
        or "\x00" in data.question
    ):
        raise HTTPException(422, "请移除联系方式、证件号码或密钥，再描述你的需求。")
    auth.limit_attempts(request, attempts, 15 if who.customer else 8, 60)
    if not slots.acquire(blocking=False):
        raise HTTPException(429, "咨询较多，请稍后再试")
    try:
        tid, sid, replay = begin(who, data)
    except Exception as exc:
        slots.release()
        if isinstance(exc, IntegrityError):
            raise HTTPException(409, "消息正在处理，请稍后查看会话") from None
        raise
    sse = wants_sse(request.headers.get("accept", ""))
    return GuideResponse(
        generate(who, data, tid, sid, replay, started, sse),
        pending_id=None if replay is not None else tid,
        media_type="text/event-stream" if sse else "application/x-ndjson",
        headers={"Cache-Control": "private, no-store", "X-Accel-Buffering": "no", "Vary": "Accept"},
    )
