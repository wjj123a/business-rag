"""Bounded context. Keep product/order pointers, never reuse an old quote or authorization."""

import re

from sqlalchemy import select

from . import agent_store, db
from . import guide_evidence as evidence
from .models import AgentRun, CustomerTurn
from .ticket_safety import sensitive

# A short explicit preference can guide an otherwise unspecified recommendation.
# Do not let an old budget override a new one or append preferences to policy questions.
GENERIC = re.compile(
    r"(?:请|帮我|给我|按(?:照)?(?:我(?:的)?)?(?:偏好|喜好)|根据我的偏好|推荐|挑选|选|适合我|的|一款|一些|商品|东西|装备|什么|有|吗|吧|好|点|[，。？?!！\s])+"
)


def load(who, sid, current):
    with db.SessionLocal() as conn:
        pref = agent_store.preference(conn, who)["preference"]
        rows = conn.execute(
            select(CustomerTurn, AgentRun.context)
            .outerjoin(AgentRun, AgentRun.turn_id == CustomerTurn.id)
            .where(
                CustomerTurn.session_id == sid,
                CustomerTurn.shop_id == who.shop,
                CustomerTurn.owner_key == who.key,
                CustomerTurn.mode.not_in(("pending", "withdrawn")),
            )
            .order_by(CustomerTurn.created_at.desc(), CustomerTurn.id.desc())
            .limit(16)
        ).all()
        pool = evidence.inventory(conn, who.shop)
        products = {pid: p["code"] for pid, p in pool["products"].items()}
        previous = {}
        ids = []
        questions = []
        for i, (t, state) in enumerate(rows):
            if t.mode != "agent" and evidence.restore(pool, t.evidence) is None:
                continue
            if i == 0 and t.mode == "agent":
                previous = state or {}
            if not ids:
                ids = [pid for pid in t.evidence.get("products", []) if pid in products]
                if t.mode == "agent" and state:
                    skus = state.get("skus") or [state.get("sku") or ""]
                    ids = list(
                        dict.fromkeys(
                            pid
                            for sku in skus
                            for pid, code in products.items()
                            if sku == code or sku.startswith(code + "-")
                        )
                    )
            # Agent history is represented by structured pointers. Never forward old
            # private answers, action snapshots or merchant replies as conversation text.
            if t.mode in ("model", "fallback") and len(questions) < 2 and not sensitive(t.question):
                questions.append(t.question[:100])
        if rows and rows[0][0].mode in ("model", "fallback") and ids:
            previous = {"skus": [products[i] for i in ids]}
        sku = (
            products.get(current, "")
            or previous.get("sku", "")
            or (products[ids[0]] if len(ids) == 1 else "")
        )
        return {
            "current_id": current,
            "sku": sku,
            "previous": previous,
            "preferences": "" if sensitive(pref) else pref,
            "history": questions[::-1],
            "previous_ids": ids[:3],
            "pool": pool,
        }


def public_context(data, context):
    pool = context["pool"]
    question = data.question
    pref = context["preferences"]
    if pref and GENERIC.fullmatch(question) and not data.product_id:
        question = "推荐" + pref
    refs, view, metrics = evidence.select_refs(
        question, pool, data.product_id, context["previous_ids"]
    )
    return refs, view, metrics, context["history"]


def product_evidence(who, question, outcome):
    """Reconnect successful SKU lookups to the revocable public catalog.

    Only forward known catalog codes and canned intent words to public retrieval.
    Never send private order text or an action proposal to an embedding provider.
    """
    if outcome.status != "ok" or outcome.preview:
        return {}
    codes = list(dict.fromkeys(s.split("-")[0] for s in outcome.context.get("skus", [])))
    if not codes or len(codes) > 3:
        return {}
    with db.SessionLocal() as conn:
        pool = evidence.inventory(conn, who.shop)
    active = {p["code"] for p in pool["products"].values()}
    if not set(codes) <= active:
        return {}
    query = " ".join(codes)
    if len(codes) > 1:
        query += " 对比"
    if re.search("视频|图片|讲解|对比|参数", question):
        query += " 图片和讲解视频"
    refs, view, metrics = evidence.select_refs(query, pool, None, [])
    if not view["products"] or not {p["code"] for p in view["products"]} <= set(codes):
        return {}
    exact = [
        v["id"]
        for p in view["products"]
        for v in p["variants"]
        if v["sku"] in outcome.context["skus"]
    ]
    if exact:
        refs["variant_ids"] = exact
        refs["digest"] = evidence.fingerprint(evidence.materialize(pool, refs))
    outcome.trace.append(
        {
            "name": "关联公开商品资料",
            "status": "ok",
            "ms": metrics["retrieval_ms"],
            "detail": "只按本店在售款号匹配，回放时重新检查",
            "round": 0,
        }
    )
    return refs
