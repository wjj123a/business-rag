"""Request-local monotonic timing. Persist only metadata, never questions or arguments."""

import re
from collections import defaultdict
from contextlib import contextmanager
from datetime import timedelta
from time import monotonic

from sqlalchemy import and_, func, or_, select

from . import agent_store
from .config import settings
from .models import (
    ActionConfirmation,
    AgentRun,
    AnswerCitation,
    ChatMessage,
    ChatSession,
    CustomerTurn,
    KnowledgeBase,
    QaRun,
    ToolCall,
    utcnow,
)
from .rag_stream import read_usage

FOLLOW_UP = {"顾客确认", "商家回复"}
LEGACY_NAMES = {
    *agent_store.LABELS.values(),
    *FOLLOW_UP,
    "公开资料检索",
    "导购回答",
    "关联公开商品资料",
}
SPAN_NAMES = LEGACY_NAMES | {
    "咨询",
    "读取店铺与会话上下文",
    "Agent 执行",
    "核对商品引用",
    "读取提示词版本",
    "导购生成与逐句校验",
    "复核权限与保存",
    "未识别工具",
}
SPAN_STATES = set(agent_store.PUBLIC_RESULTS) | {
    "pending",
    "budget",
    "refused",
    "success",
    "confirm",
    "failed",
    "skipped",
}
SAFE_DETAIL = re.compile(
    r"(?:本地规则|第 \d{1,2} 轮)(?: · (?:输入|输出) \d{1,10} Token){0,2}"
    r"|已审核问答直接匹配|公开依据 \d{1,3} 条 · 向量[已未]使用 · 重排[已未]使用"
    r"|(?:稳定前缀|问题前置)(?: · 回退至公开依据 · (?:ValueError|IncompleteStream|TypeError|"
    r"KeyError|IndexError|HTTPStatusError|ReadTimeout|ConnectTimeout|TimeoutError|ConnectError))?"
)


def public_span(step, index):
    """Project a closed set of fields, including for rows written by earlier releases."""
    name, status, detail = step.get("name"), step.get("status"), step.get("detail")
    parent = step.get("parent_id")
    return {
        "id": str(step["id"]) if str(step.get("id", "")).isdigit() else str(index),
        "parent_id": parent if isinstance(parent, str) and parent.isdigit() else None,
        "name": name if name in SPAN_NAMES else "历史步骤",
        "status": status if status in SPAN_STATES else "unreported",
        "start_ms": number(step.get("start_ms")),
        "ms": number(step.get("ms")),
        "detail": detail if isinstance(detail, str) and SAFE_DETAIL.fullmatch(detail) else "",
    }


def model_label(value):
    secrets = (settings.api_key, settings.agent_api_key, settings.deepseek_api_key)
    if not value:
        return ""
    if (
        not isinstance(value, str)
        or not re.fullmatch(r"[a-zA-Z0-9][\w./:-]{0,63}", value)
        or value.lower().startswith("sk-")
        or any(s and s in value for s in secrets)
    ):
        return "已配置模型"
    return value


class Timeline:
    """Each parallel operation reports its own start. Never infer offsets from summed times."""

    def __init__(self, started):
        self.started = started
        self.spans = []
        self.first = None
        self.tool_ok = self.tool_total = 0
        self.plans = []
        self.root = self.begin("咨询", start=started)

    def at(self, timestamp):
        return max(0, round((timestamp - self.started) * 1000, 2))

    def begin(self, name, *, start=None, parent=None):
        row = {
            "id": str(len(self.spans)),
            "parent_id": parent if parent is not None else ("0" if self.spans else None),
            "name": name,
            "status": "ok",
            "start_ms": self.at(start if start is not None else monotonic()),
            "detail": "",
        }
        self.spans.append(row)
        return row

    def end(self, row):
        row["ms"] = round(self.at(monotonic()) - row["start_ms"], 2)

    @contextmanager
    def span(self, name):
        row = self.begin(name)
        try:
            yield row
        finally:
            self.end(row)

    def agent_observer(self, parent):
        def observe(name, status, start, round_number, usage):
            row = self.begin(agent_store.LABELS.get(name, "未识别工具"), start=start, parent=parent)
            self.end(row)
            row["status"] = status
            row["detail"] = f"第 {round_number} 轮" if round_number else "本地规则"
            if name == "planner" and status != "budget":
                counts = read_usage(usage)
                self.plans.append(counts)
                if "prompt_tokens" in counts:
                    row["detail"] += f" · 输入 {counts['prompt_tokens']} Token"
                if "completion_tokens" in counts:
                    row["detail"] += f" · 输出 {counts['completion_tokens']} Token"
            elif name not in ("planner", "policy", "fallback"):
                self.tool_total += 1
                self.tool_ok += int(status in ("ok", "preview"))

        return observe

    def finish(self, metrics, status):
        self.root["status"] = status
        self.end(self.root)
        counts = read_usage(metrics.get("usage"))
        if self.plans:
            # A partial multi-round total must not look like the full bill.
            counts = {k: v for k, v in counts.items() if all(k in p for p in self.plans)}
        return {
            **metrics,
            "timeline": sorted(self.spans, key=lambda s: s["start_ms"]),
            "tool_ok": self.tool_ok,
            "tool_total": self.tool_total,
            "reported": counts,
            "ttft_ms": round(self.at(self.first)) if self.first else round(self.root["ms"]),
            "total_ms": round(self.root["ms"]),
            "streamed": self.first is not None,
        }


def recent(conn, shop_id, days, trace_id=None):
    """One tenant, two bounded queries. Historical offsets stay unknown."""
    query = (
        select(
            AgentRun.id,
            AgentRun.created_at,
            AgentRun.status,
            AgentRun.total_ms,
            AgentRun.usage,
            CustomerTurn.mode,
            CustomerTurn.metrics,
            ActionConfirmation.status.label("action_status"),
            ActionConfirmation.expires_at,
        )
        .join(CustomerTurn, CustomerTurn.id == AgentRun.turn_id)
        .outerjoin(
            ActionConfirmation,
            and_(ActionConfirmation.run_id == AgentRun.id, ActionConfirmation.shop_id == shop_id),
        )
        .where(AgentRun.shop_id == shop_id, CustomerTurn.shop_id == shop_id)
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(100)
    )
    now = utcnow()
    if days:
        query = query.where(AgentRun.created_at >= now - timedelta(days=days))
    if trace_id:
        query = query.where(or_(AgentRun.id == trace_id, CustomerTurn.id == trace_id))
    runs = conn.execute(query).all()
    steps = defaultdict(list)
    if runs:
        for rid, step in conn.execute(
            select(ToolCall.run_id, ToolCall.step)
            .where(ToolCall.run_id.in_([r.id for r in runs]))
            .order_by(ToolCall.ordinal)
        ):
            steps[rid].append(step)
    result = []
    for r in runs:
        m = r.metrics or {}
        spans = [
            public_span(s, i) for i, s in enumerate(m.get("timeline", ())) if isinstance(s, dict)
        ]
        legacy = not spans
        for step in steps[r.id]:
            label = step.get("name")
            follow = label in FOLLOW_UP
            if not legacy and not follow:
                continue
            spans.append(
                {
                    "id": f"extra-{len(spans)}",
                    "parent_id": None,
                    "name": label if label in LEGACY_NAMES else "历史步骤",
                    "status": step.get("status")
                    if step.get("status") in SPAN_STATES
                    else "unreported",
                    "start_ms": None,
                    "ms": number(step.get("ms")),
                    "detail": "后续操作，单独计时" if follow else "历史记录未采集起点",
                }
            )
        # Old Agent totals may omit one or more planner rounds. Do not price them as complete.
        fallback = {} if r.mode == "agent" else r.usage
        counts = read_usage(m.get("reported", fallback))
        expired = r.action_status == "pending" and r.expires_at <= now
        result.append(
            {
                "id": r.id,
                "source": "agent",
                "created_at": agent_store.iso(r.created_at),
                "mode": r.mode,
                "status": "expired" if expired else r.status,
                "model": model_label(m.get("model")),
                "prompt_version": number(m.get("prompt_version")),
                "ttft_ms": number(m.get("ttft_ms")),
                "total_ms": r.total_ms,
                "input_tokens": counts.get("prompt_tokens"),
                "output_tokens": counts.get("completion_tokens"),
                "cached_tokens": counts.get("cached_tokens"),
                "spans": spans,
                "tool_ok": number(m.get("tool_ok")),
                "tool_total": number(m.get("tool_total")),
                "streamed": m.get("streamed") if type(m.get("streamed")) is bool else None,
                "stable_prefix": m.get("stable_prefix")
                if type(m.get("stable_prefix")) is bool
                else None,
                "parameters": public_parameters(m),
            }
        )
    return result


def public_parameters(metrics):
    """Public retrieval knobs, no product, customer or session identifiers."""
    if metrics.get("reviewed_match"):
        return ["审核问答直出"]
    params = []
    weight = metrics.get("dense_weight")
    if type(weight) in (int, float) and 0 <= weight <= 1:
        params.append(f"稠密权重 {weight:g}")
    if type(metrics.get("reranked")) is bool:
        params.append("已重排" if metrics["reranked"] else "未重排")
    if metrics.get("fallback_reason"):
        params.append("生成异常，回退至公开依据")
    return params


STAGES = {
    "rewrite": ("查询改写", "词"),
    "keyword": ("关键词召回", "条"),
    "vector": ("向量召回", "条"),
    "fusion": ("融合排序", "条"),
    "rerank": ("重排", "条输入"),
    "context": ("选入上下文", "条"),
}
ENGINES = {
    "同义词与分词",
    "Elasticsearch",
    "ES → 本地 BM25",
    "本地 BM25",
    "kNN",
    "本地向量",
    "RRF · k=60",
    "相关性重排",
    "保留融合排名",
}


def number(value):
    return value if type(value) in (float, int) and 0 <= value < 2**53 else None


def rag_spans(row, citations):
    m = row.detail or {}
    spans = []

    def add(key, name, status, ms=None, detail=""):
        spans.append(
            {
                "id": key,
                "name": name,
                "status": status,
                "start_ms": None,
                "parent_id": None,
                "ms": number(ms),
                "detail": detail,
            }
        )

    retrieval = m.get("retrieval") or {}
    if row.route == "facts":
        add("facts", "结构化事实查询", "done", m.get("retrieval_ms"), "直接回答，未走文档检索")
    elif retrieval.get("stages"):
        for key, (name, unit) in STAGES.items():
            stage = retrieval["stages"].get(key) or {}
            state = stage.get("status")
            if state not in ("done", "skipped", "off", "fallback", "partial"):
                state = "unreported"
            details = []
            engine = stage.get("engine")
            if isinstance(engine, str) and (
                engine in ENGINES or re.fullmatch(r"去重 · 最多 \d{1,3} 条", engine)
            ):
                details.append(engine)
            if key == "rewrite" and type(stage.get("changed")) is bool:
                details.append("已改写" if stage["changed"] else "沿用原查询")
            count = number(stage.get("count"))
            if count is not None:
                details.append(f"{count} {unit}")
            add(key, name, state, stage.get("ms"), " · ".join(details))
    elif m.get("retrieval_ms") is not None:
        add("legacy", "检索与准备", "done", m["retrieval_ms"], "历史记录未采集分步耗时")
    if m.get("model"):
        add(
            "generation",
            "生成与引用校验",
            row.status,
            m.get("generation_ms"),
            "生成异常，已改用原文"
            if m.get("generation_error") and row.status == "fallback"
            else "生成结果未通过校验，已改用原文"
            if row.status == "fallback"
            else "",
        )
    elif row.status == "fallback":
        add("excerpt", "原文检索模式", "off", detail="未启用云端生成")
    if row.status != "running":
        add("citations", "已保存引用", "done", detail=f"{citations} 条")
    return spans


def knowledge(conn, shop_id, user_id, days, trace_id=None):
    """Only the authenticated administrator's own knowledge requests in this shop."""
    query = (
        select(QaRun.id, QaRun.created_at, QaRun.answer_id, QaRun.route, QaRun.status, QaRun.detail)
        .join(ChatMessage, ChatMessage.id == QaRun.answer_id)
        .join(ChatSession, ChatSession.id == ChatMessage.session_id)
        .join(KnowledgeBase, KnowledgeBase.id == ChatSession.kb_id)
        .where(
            QaRun.user_id == user_id,
            ChatSession.user_id == user_id,
            KnowledgeBase.shop_id == shop_id,
        )
    )
    if days:
        query = query.where(QaRun.created_at >= utcnow() - timedelta(days=days))
    if trace_id:
        direct = or_(QaRun.id == trace_id, QaRun.answer_id == trace_id)
        query = query.where(or_(direct, QaRun.request_key == trace_id)).order_by(direct.desc())
    rows = conn.execute(
        query.order_by(QaRun.created_at.desc(), QaRun.id.desc()).limit(1 if trace_id else 100)
    ).all()
    if not rows:
        return []
    citations = dict(
        conn.execute(
            select(AnswerCitation.message_id, func.count())
            .where(AnswerCitation.message_id.in_([row.answer_id for row in rows]))
            .group_by(AnswerCitation.message_id)
        ).all()
    )
    result = []
    for row in rows:
        m = row.detail or {}
        usage = read_usage(m.get("usage"))
        params = []
        elapsed = number((m.get("retrieval") or {}).get("elapsed_ms"))
        if elapsed is not None:
            params.append(f"检索 {elapsed:g} ms")
        if m.get("as_of"):
            params.append("指定了适用日期")
        result.append(
            {
                "source": "rag",
                "id": row.id,
                "created_at": agent_store.iso(row.created_at),
                "mode": row.route if row.route in ("document", "facts", "pending") else "unknown",
                "status": row.status
                if row.status in ("done", "error", "fallback", "running", "cancelled")
                else "unreported",
                "model": model_label(m.get("model")),
                "prompt_version": number(m.get("prompt_version")),
                "stable_prefix": None,
                "ttft_ms": number(m.get("first_token_ms")),
                "total_ms": number(m.get("elapsed_ms")),
                "input_tokens": usage.get("prompt_tokens"),
                "output_tokens": usage.get("completion_tokens"),
                "cached_tokens": usage.get("cached_tokens"),
                "spans": rag_spans(row, citations.get(row.answer_id, 0)),
                "parameters": params,
                "tool_ok": None,
                "tool_total": None,
            }
        )
    return result
