"""Merchant evaluation workbench. Every object lookup is scoped by managed_shop."""

import hashlib
import json
import unicodedata
from collections import defaultdict
from datetime import timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field
from sqlalchemy import func, select

from . import auth, commerce, db, eval_engine, eval_trace
from .config import settings
from .eval_jobs import finish
from .eval_metrics import estimate, summary, trace_summary
from .eval_models import (
    EvalCase,
    EvalResult,
    EvalRun,
    EvalSettings,
    PromptActivation,
    PromptVersion,
)
from .eval_settings import get_prompt, iso, prompt_view
from .models import Shop, utcnow
from .shop_orders import Input, lock_one
from .ticket_safety import safe_note

router = APIRouter(prefix="/merchant/{shop_id}/eval")
shop_dep = Depends(commerce.managed_shop)
conn_dep = Depends(db.get_db)
user_dep = Depends(auth.admin)
Price = Annotated[float, Field(ge=0, le=100000, allow_inf_nan=False)]


class Rates(Input):
    input: Price | None = None
    output: Price | None = None
    cached: Price | None = None


class Prompt(Input):
    body: str = Field(max_length=1000)
    stable_prefix: bool = True


class Activate(Input):
    expected_id: str = Field(min_length=1, max_length=64)


class Case(Input):
    kind: Literal["product", "policy", "reject"]
    question: str = Field(min_length=1, max_length=300)
    expected: list[str] = Field(max_length=5)


class Toggle(Input):
    enabled: bool


class Launch(Input):
    name: str = Field(min_length=1, max_length=60)
    k: int = Field(3, ge=1, le=5)
    dense_weight: float = Field(0, ge=0, le=1, allow_inf_nan=False)
    projection: int = Field(0, ge=0)
    rerank: bool = False
    cloud: bool = False
    prompt_id: str = Field("default", min_length=1, max_length=64)
    case_ids: list[str] | None = Field(None, min_length=1, max_length=120)


class Review(Input):
    review: Literal["pass", "fail"] | None
    note: str = Field("", max_length=400)


def clean(text):
    safe_note(text)
    if any(unicodedata.category(c) in ("Cf", "Cs", "Cc") and c not in "\n\r\t" for c in text):
        raise HTTPException(422, "请移除隐藏字符")


def locked(conn, shop):
    lock_one(conn, Shop, Shop.id == shop.id)


def prefs(conn, sid, create=False):
    row = conn.scalar(select(EvalSettings).filter_by(shop_id=sid))
    if not row and create:
        row = EvalSettings(shop_id=sid, rates={})
        conn.add(row)
    return row


def rates(row):
    return Rates(**(row.rates if row else {})).model_dump()


def cases(conn, sid):
    rows = conn.scalars(
        select(EvalCase).filter_by(shop_id=sid).order_by(EvalCase.created_at, EvalCase.id)
    ).all()
    flags = {r.builtin_key: r.enabled for r in rows}
    fixed = [
        dict(c, builtin_key=c["id"], builtin=True, enabled=flags.get(c["id"], True))
        for c in eval_engine.builtin_cases()
    ]
    return fixed + [
        {
            "id": r.id,
            "kind": r.kind,
            "question": r.question,
            "expected": r.expected,
            "builtin": False,
            "enabled": r.enabled,
        }
        for r in rows
        if not r.builtin_key
    ]


def result_view(run, row):
    return dict(
        **row.output, id=row.id, case=run.cases[row.ordinal], review=row.review, note=row.note
    )


def view(run, rows, full=False):
    report = {
        "id": run.id,
        "name": run.name,
        "status": run.status,
        "created_at": iso(run.created_at),
        "finished_at": iso(run.finished_at),
        "error": run.error,
        "dataset_hash": run.dataset_hash,
        "total": len(run.cases),
        "done": len(rows),
        "config": run.config,
        "rates": run.rates,
        "summary": summary(
            [dict(**r.output["metrics"], passed=r.output["passed"], review=r.review) for r in rows]
            if full
            else rows
        ),
    }
    if full:
        report.update(results=[result_view(run, r) for r in rows], cases=run.cases)
    return report


def lookup(conn, sid, rid):
    r = conn.scalar(select(EvalRun).filter_by(shop_id=sid, id=rid))
    if not r:
        raise HTTPException(404, "未找到本店实验")
    return r


@router.get("/overview")
def overview(shop=shop_dep, conn=conn_dep):
    pref = prefs(conn, shop.id)
    prompts = [
        prompt_view(r)
        for r in conn.scalars(
            select(PromptVersion).filter_by(shop_id=shop.id).order_by(PromptVersion.version.desc())
        )
    ] + [prompt_view(None)]
    runs = conn.scalars(
        select(EvalRun).filter_by(shop_id=shop.id).order_by(EvalRun.created_at.desc()).limit(50)
    ).all()
    grouped = defaultdict(list)
    if runs:
        # Poll only scores, never materialize thousands of answers and traces for the list.
        scores = select(
            EvalResult.run_id,
            EvalResult.output["metrics"],
            EvalResult.output["passed"].as_boolean(),
            EvalResult.review,
        ).where(EvalResult.run_id.in_([x.id for x in runs]))
        for rid, metrics, passed, review in conn.execute(scores):
            grouped[rid].append(dict(**metrics, passed=passed, review=review))
    return {
        "capabilities": eval_engine.describe(),
        "cases": cases(conn, shop.id),
        "prompts": prompts,
        "active_id": (pref and pref.active_id) or "default",
        "rates": rates(pref),
        "runs": [view(r, grouped[r.id]) for r in runs],
    }


@router.put("/rates")
def pricing(data: Rates, shop=shop_dep, conn=conn_dep):
    locked(conn, shop)
    prefs(conn, shop.id, True).rates = data.model_dump()
    conn.commit()
    return data


@router.post("/prompts", status_code=201)
def save_prompt(data: Prompt, shop=shop_dep, conn=conn_dep, user=user_dep):
    clean(data.body)
    locked(conn, shop)
    last = (
        conn.scalar(select(func.max(PromptVersion.version)).where(PromptVersion.shop_id == shop.id))
        or 0
    )
    row = PromptVersion(shop_id=shop.id, actor_id=user.id, version=last + 1, **data.model_dump())
    conn.add(row)
    conn.commit()
    return prompt_view(row)


@router.post("/prompts/{pid}/activate")
def activate(pid: str, data: Activate, shop=shop_dep, conn=conn_dep, user=user_dep):
    locked(conn, shop)
    p = get_prompt(conn, shop.id, pid)
    clean(p["body"])
    pref = prefs(conn, shop.id, True)
    current = pref.active_id or "default"
    if current != data.expected_id:
        raise HTTPException(409, "线上版本已变更，请刷新核对")
    if current != pid:
        new = None if pid == "default" else pid
        conn.add(
            PromptActivation(
                shop_id=shop.id, actor_id=user.id, previous_id=pref.active_id, prompt_id=new
            )
        )
        pref.active_id = new
    conn.commit()
    return p


@router.post("/cases", status_code=201)
def add_case(data: Case, shop=shop_dep, conn=conn_dep):
    clean(data.question)
    caps = eval_engine.describe()
    allowed = caps["products"] if data.kind == "product" else caps["policies"]
    if data.kind == "reject":
        if data.expected:
            raise HTTPException(422, "拒答题请留空预期依据")
    elif (
        not data.expected
        or len(set(data.expected)) != len(data.expected)
        or not set(data.expected) <= set(allowed)
    ):
        raise HTTPException(422, "请选择固定语料中不重复的预期依据")
    locked(conn, shop)
    if (
        conn.scalar(
            select(func.count()).select_from(EvalCase).filter_by(shop_id=shop.id, builtin_key=None)
        )
        >= 60
    ):
        raise HTTPException(409, "每店最多保存 60 道自定义题")
    row = EvalCase(shop_id=shop.id, **data.model_dump())
    conn.add(row)
    conn.commit()
    return dict(id=row.id, builtin=False, enabled=True, **data.model_dump())


@router.put("/cases/{cid}")
def toggle(cid: str, data: Toggle, shop=shop_dep, conn=conn_dep):
    locked(conn, shop)
    case = next((c for c in cases(conn, shop.id) if c["id"] == cid), None)
    if not case:
        raise HTTPException(404, "题目不存在")
    if case["builtin"]:
        row = conn.scalar(select(EvalCase).filter_by(shop_id=shop.id, builtin_key=cid))
        if not row:
            row = EvalCase(
                shop_id=shop.id,
                builtin_key=cid,
                **{k: case[k] for k in ("kind", "question", "expected")},
            )
            conn.add(row)
    else:
        row = conn.get(EvalCase, cid)
    row.enabled = data.enabled
    conn.commit()
    return dict(case, enabled=data.enabled)


def fingerprint(selected, corpus):
    # Hash semantic inputs in fixed order. Equivalent re-created custom cases can compare.
    samples = [{k: c[k] for k in ("kind", "question", "expected")} for c in selected]
    return hashlib.sha256(
        json.dumps([corpus, samples], ensure_ascii=False, sort_keys=True).encode()
    ).hexdigest()


@router.post("/runs", status_code=202)
def launch(data: Launch, shop=shop_dep, conn=conn_dep, user=user_dep):
    clean(data.name)
    locked(conn, shop)
    if conn.scalar(
        select(EvalRun.id)
        .where(EvalRun.shop_id == shop.id, EvalRun.status.in_(("queued", "running")))
        .limit(1)
    ):
        raise HTTPException(409, "本店已有进行中的实验，请稍后再试")
    wanted = set(data.case_ids or [])
    selected = [
        c for c in cases(conn, shop.id) if c["enabled"] and (not wanted or c["id"] in wanted)
    ]
    if not selected or (wanted and len(selected) != len(data.case_ids)):
        raise HTTPException(422, "请选择本店已启用的题目，不能重复")
    p = get_prompt(conn, shop.id, data.prompt_id)
    caps = eval_engine.describe()
    if data.dense_weight and not caps["dense_available"]:
        raise HTTPException(422, "本地向量模型不可用，请将稠密权重设为零")
    if data.projection and (not data.dense_weight or data.projection >= caps["dimension"]):
        raise HTTPException(422, "投影需要启用向量，目标维度必须小于原始维度")
    if data.rerank and not caps["rerank_available"]:
        raise HTTPException(422, "未配置可用的重排服务")
    if data.cloud and (not caps["cloud_available"] or len(selected) > 5):
        raise HTTPException(422, "请确认模型可用，云端实验每次最多选 5 道题")
    recent = conn.execute(
        select(EvalRun.config, EvalRun.cases).where(
            EvalRun.shop_id == shop.id, EvalRun.created_at >= utcnow() - timedelta(hours=1)
        )
    ).all()
    if len(recent) >= 30 or (
        data.cloud and sum(len(q) for cfg, q in recent if cfg["cloud"]) + len(selected) > 15
    ):
        raise HTTPException(429, "已达本店每小时实验或云端题数上限，请稍后再试")
    corpus = eval_engine.dataset_hash()
    config = dict(
        **data.model_dump(exclude={"name", "case_ids"}),
        version=p["version"],
        stable_prefix=p["stable_prefix"],
        model=settings.llm_model if data.cloud else "",
        dimension=caps["dimension"],
        rerank_mode=caps["rerank_mode"] if data.rerank else "none",
        corpus=corpus,
    )
    row = EvalRun(
        shop_id=shop.id,
        actor_id=user.id,
        name=data.name,
        cases=selected,
        config=config,
        dataset_hash=fingerprint(selected, corpus),
        rates=rates(prefs(conn, shop.id)),
    )
    conn.add(row)
    conn.commit()
    return view(row, [])


@router.get("/runs/{rid}")
def detail(rid: str, shop=shop_dep, conn=conn_dep):
    run = lookup(conn, shop.id, rid)
    rows = conn.scalars(select(EvalResult).filter_by(run_id=rid).order_by(EvalResult.ordinal)).all()
    return view(run, rows, True)


@router.post("/runs/{rid}/cancel")
def cancel(rid: str, shop=shop_dep, conn=conn_dep):
    run = lock_one(conn, EvalRun, EvalRun.id == rid, EvalRun.shop_id == shop.id)
    if run.status in ("queued", "running"):
        finish(run, "cancelled", "停止后续题目，已发出的请求仍可能计费。")
        conn.commit()
    return {"status": run.status}


@router.put("/results/{result_id}/review")
def review(result_id: str, data: Review, shop=shop_dep, conn=conn_dep, user=user_dep):
    clean(data.note)
    owned = select(EvalRun.id).filter_by(shop_id=shop.id)
    row = lock_one(conn, EvalResult, EvalResult.id == result_id, EvalResult.run_id.in_(owned))
    row.review, row.note, row.reviewer_id, row.reviewed_at = (
        data.review,
        data.note,
        user.id,
        utcnow(),
    )
    conn.commit()
    return data


@router.get("/traces")
def traces(
    days: int = 7,
    source: Literal["agent", "rag"] = "agent",
    trace_id: Annotated[str | None, Query(pattern=r"^[A-Za-z0-9_.:-]{1,128}$")] = None,
    shop=shop_dep,
    conn=conn_dep,
    user=user_dep,
):
    if days not in (7, 30):
        raise HTTPException(422, "请选择近 7 或 30 天")
    tariff = rates(prefs(conn, shop.id))
    if trace_id:
        # A stable record link survives the rolling window and the latest-100 limit.
        items = eval_trace.recent(conn, shop.id, 0, trace_id)
        if not items:
            items = eval_trace.knowledge(conn, shop.id, user.id, 0, trace_id)
    elif source == "rag":
        items = eval_trace.knowledge(conn, shop.id, user.id, days)
    else:
        items = eval_trace.recent(conn, shop.id, days)
    for item in items:
        item["cost"] = estimate(item, tariff)
    return {"items": items, "summary": trace_summary(items)}
