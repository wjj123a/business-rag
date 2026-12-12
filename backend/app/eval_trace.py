"""Request-local monotonic timing. Persist only metadata, never questions or arguments."""

import re
from collections import defaultdict
from contextlib import contextmanager
from datetime import timedelta
from time import monotonic

from sqlalchemy import and_, select

from . import agent_store
from .config import settings
from .models import ActionConfirmation, AgentRun, CustomerTurn, ToolCall, utcnow
from .rag_stream import read_usage

FOLLOW_UP = {"顾客确认", "商家回复"}
LEGACY_NAMES = {
    *agent_store.LABELS.values(),
    *FOLLOW_UP,
    "公开资料检索",
    "导购回答",
    "关联公开商品资料",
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


def recent(conn, shop_id, days):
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
        spans = list(m.get("timeline", ()))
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
                    "status": step.get("status", ""),
                    "start_ms": None,
                    "ms": step.get("ms"),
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
                "created_at": agent_store.iso(r.created_at),
                "mode": r.mode,
                "status": "expired" if expired else r.status,
                "model": model_label(m.get("model")),
                "prompt_version": m.get("prompt_version"),
                "ttft_ms": m.get("ttft_ms"),
                "total_ms": r.total_ms,
                "input_tokens": counts.get("prompt_tokens"),
                "output_tokens": counts.get("completion_tokens"),
                "cached_tokens": counts.get("cached_tokens"),
                "spans": spans,
                "tool_ok": m.get("tool_ok"),
                "tool_total": m.get("tool_total"),
                "streamed": m.get("streamed"),
                "stable_prefix": m.get("stable_prefix"),
            }
        )
    return result
