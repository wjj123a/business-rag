"""A durable, single-consumer evaluation lane, independent of ingestion and live chat.

Only the claim and per-case commits hold locks. A lost worker fails the run rather
than silently retrying a potentially billed request.
"""

import logging
import time
from datetime import timedelta

from sqlalchemy import select, update

from . import db, eval_engine
from .config import settings
from .eval_metrics import measured
from .eval_models import EvalResult, EvalRun
from .eval_settings import get_prompt
from .models import utcnow
from .shop_orders import lock_one

log = logging.getLogger(__name__)


def finish(run, status, error=""):
    run.status = status
    run.error = error
    run.finished_at = run.updated_at = utcnow()


def claim():
    now = utcnow()
    with db.SessionLocal.begin() as conn:
        conn.execute(
            update(EvalRun)
            .where(EvalRun.status == "running", EvalRun.updated_at < now - timedelta(minutes=10))
            .values(
                status="failed",
                error="执行中断，已保留完成的题目。请核对用量后再运行。",
                finished_at=now,
                updated_at=now,
            )
        )
        run = conn.scalar(
            select(EvalRun)
            .where(EvalRun.status == "queued")
            .order_by(EvalRun.created_at, EvalRun.id)
            .limit(1)
            .with_for_update(skip_locked=True)
        )
        if not run:
            return None
        run.status = "running"
        run.updated_at = now
        return run.id


def evaluate_one(case, config, rates):
    started = time.monotonic()
    try:
        result = eval_engine.evaluate(case, config)
        result["metrics"] = measured(result["metrics"], rates)
        result.setdefault("detail", "")
        return result
    except (ValueError, TypeError, LookupError, RuntimeError, OSError) as exc:
        # Raw provider and SQL exception strings can contain credentials or user content.
        log.warning("Evaluation case failed (%s)", type(exc).__name__)
        return {
            "answer": "",
            "actual": [],
            "passed": False,
            "reason": "执行异常",
            "detail": "核对模型配置、检索服务或题目类型后重试。",
            "steps": [],
            "metrics": measured({"total_ms": round((time.monotonic() - started) * 1000)}, rates),
        }


def execute(rid):
    with db.SessionLocal.begin() as conn:
        run = conn.get(EvalRun, rid)
        if run.status != "running":
            return
        cfg = run.config
        caps = eval_engine.describe()
        if (
            cfg["corpus"] != eval_engine.dataset_hash()
            or (
                cfg["cloud"] and (cfg["model"] != settings.llm_model or not caps["cloud_available"])
            )
            or (
                cfg["dense_weight"]
                and (not caps["dense_available"] or cfg["dimension"] != caps["dimension"])
            )
            or (cfg["rerank"] and cfg["rerank_mode"] != caps["rerank_mode"])
        ):
            finish(run, "failed", "题库或执行环境已变化，请刷新后重新创建实验。")
            return
        config = {**cfg, "prompt": get_prompt(conn, run.shop_id, cfg["prompt_id"])["body"]}
        cases, rates = run.cases, run.rates
    for ordinal, case in enumerate(cases):
        with db.SessionLocal() as conn:
            if conn.scalar(select(EvalRun.status).where(EvalRun.id == rid)) != "running":
                return
        result = evaluate_one(case, config, rates)
        with db.SessionLocal.begin() as conn:
            run = lock_one(conn, EvalRun, EvalRun.id == rid)
            if run.status not in ("running", "cancelled"):
                return
            # Preserve usage for the in-flight case even if cancelled in the meantime.
            conn.add(EvalResult(run_id=rid, ordinal=ordinal, output=result))
            run.updated_at = utcnow()
            if run.status == "cancelled":
                return
            if ordinal + 1 == len(cases):
                finish(run, "completed")


def once():
    rid = claim()
    if not rid:
        return False
    try:
        execute(rid)
    except Exception as exc:  # noqa: BLE001 - isolate failed jobs, including model library errors
        log.warning("Evaluation run %s failed (%s)", rid, type(exc).__name__)
        with db.SessionLocal.begin() as conn:
            row = lock_one(conn, EvalRun, EvalRun.id == rid)
            if row.status == "running":
                finish(row, "failed", "执行中断，已保留完成的题目。")
    return True


def loop():
    while True:
        try:
            if not once():
                time.sleep(2)
        except Exception as exc:  # noqa: BLE001 - a transient failure must not kill the only consumer
            log.warning("Evaluation queue unavailable (%s)", type(exc).__name__)
            time.sleep(5)
