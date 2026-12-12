"""Persistence boundary. The planner cannot execute actions or choose an identity."""

import hashlib
import json
from datetime import UTC, timedelta
from time import monotonic

from fastapi import HTTPException
from sqlalchemy import delete, func, select

from . import agent_cards, agent_tools, db, tickets
from .agent_protocol import Result, Tool
from .models import ActionConfirmation as Action
from .models import AgentRun, Customer, CustomerMemory, Ticket, ToolCall, utcnow
from .shop_orders import Input, lock_one

TITLES = {
    "add_to_cart": "加入购物车",
    "cancel_order": "取消待付款订单",
    "refund_order": "未发货订单模拟退款",
    "confirm_receipt": "确认收货",
    "request_handoff": "提交人工留言",
}
LABELS = dict(
    TITLES,
    planner="模型决策",
    fallback="本地规则",
    policy="权限与风险检查",
    search_products="查找商品",
    product_detail="商品详情",
    check_price="查询标价",
    check_stock="核验库存",
    promotion_rules="优惠规则",
    coupon_eligibility="首单资格",
    quote_item="单品估价",
    view_cart="查看购物车",
    quote_cart="购物车估价",
    list_orders="查找订单",
    order_detail="核对订单",
    track_order="物流进度",
    refund_eligibility="退款资格",
    compare_purchase="历史购买比价",
)


def iso(value):
    return value.replace(tzinfo=UTC).isoformat()


def preference(conn, who):
    if not who.customer:
        return {"preference": "", "expires_at": None}
    m = conn.scalar(select(CustomerMemory).filter_by(shop_id=who.shop, customer_id=who.customer))
    if m and m.expires_at > utcnow():
        return {"preference": m.preference, "expires_at": iso(m.expires_at)}
    return {"preference": "", "expires_at": None}


def expire_memories():
    with db.SessionLocal.begin() as conn:
        conn.execute(delete(CustomerMemory).where(CustomerMemory.expires_at <= utcnow()))


def save_preference(who, text):
    with db.SessionLocal.begin() as conn:
        lock_one(conn, Customer, Customer.id == who.customer, Customer.shop_id == who.shop)
        conn.execute(delete(CustomerMemory).filter_by(shop_id=who.shop, customer_id=who.customer))
        if text:
            conn.add(
                CustomerMemory(
                    shop_id=who.shop,
                    customer_id=who.customer,
                    preference=text,
                    expires_at=utcnow() + timedelta(days=30),
                )
            )
        return preference(conn, who)


def extra_tools(question):
    def handoff(conn, who, args):
        if not who.customer:
            return Result("请先登录商城。", code="login")
        text = f"将你的商城用户名和本条留言发给本店管理员。只分享下面这条消息，提交后请回到原会话刷新查看回复。\n“{question}”"
        return Result(text, preview={"question": question})

    return {
        "request_handoff": Tool(
            "登记本店人工留言，须本人确认，仅转交当前问题。", Input, handoff, login=True, write=True
        )
    }


def digest(a):
    data = [a.shop_id, a.customer_id, a.run_id, a.tool, a.snapshot, a.summary, iso(a.expires_at)]
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def action_view(a):
    left = max(0, (a.expires_at - utcnow()).total_seconds())
    status = "expired" if a.status == "pending" and not left else a.status
    review = agent_cards.review(a) if digest(a) == a.action_hash else None
    return dict(
        id=a.id,
        title=TITLES[a.tool],
        summary=a.summary,
        status=status,
        expires_at=iso(a.expires_at),
        remaining_seconds=int(left),
        result=("商家回复 · " + a.reply if a.reply else a.result),
        **({"review": review} if review else {}),
        **(
            {}
            if a.tool == "request_handoff"
            else {"target": "cart" if a.tool == "add_to_cart" else "orders"}
        ),
    )


def step(name, status, ms, detail, round=0):
    # Never project raw provider responses, customer text or tool arguments into the merchant log.
    return {
        "name": LABELS.get(name, name)[:48],
        "status": status[:32],
        "ms": max(0, int(ms)),
        "detail": detail[:180],
        "round": int(round),
    }


PUBLIC_NAMES = set(LABELS.values()) | {
    "公开资料检索",
    "关联公开商品资料",
    "导购回答",
    "顾客确认",
    "商家回复",
}
PUBLIC_RESULTS = {
    "ok": "已核对本店数据",
    "preview": "已生成预览，尚未执行",
    "login": "请先登录本店顾客账号",
    "blocked": "当前请求无法办理",
    "unknown_tool": "未找到可用服务",
    "invalid_args": "查询条件无法核实",
    "not_found": "未找到匹配记录",
    "clarify": "需要补充查询条件",
    "timeout": "查询超时，未取得结果",
    "error": "本次查询暂不可用",
    "repeat": "已跳过重复请求",
    "fallback": "已使用核验过的公开资料",
    "unknown": "未找到足够的公开资料",
    "withdrawn": "资料已变更",
    "model": "已核对回答与公开依据",
    "confirmed": "已执行确认的操作",
    "dismissed": "已放弃，未执行",
    "expired": "确认过期，未执行",
    "stale": "业务状态已变化，未执行",
}
PUBLIC_SUCCESS = {
    "模型决策": "已核对可用的查询方式",
    "本地规则": "已切换为本店查询规则",
    "权限与风险检查": "已核对当前身份的访问范围",
    "公开资料检索": "已匹配本店公开资料",
    "关联公开商品资料": "已核对本店在售商品的公开资料",
    "物流进度": "已查询模拟配送记录",
    "核对订单": "已核对订单商品与金额",
    "退款资格": "已核对当前订单的售后条件",
    "查找订单": "已查询本店订单记录",
    "核验库存": "已核对在售规格的库存",
    "购物车估价": "已核对购物车与优惠",
    "商家回复": "已收到商家回复",
}


def customer_step(name, status, ms, round):
    """A closed vocabulary for both live events and older stored traces."""
    label = LABELS.get(name, name)
    label = label if label in PUBLIC_NAMES else "工具检查"
    if label == "模型决策" and status == "budget":
        status = "fallback"
    if status not in PUBLIC_RESULTS:
        status = "error"
    detail = PUBLIC_RESULTS[status]
    if status == "ok":
        detail = PUBLIC_SUCCESS.get(label, detail)
    elif label == "模型决策" and status == "fallback":
        detail = "本次使用店铺规则核对请求"
    elif label == "模型决策":
        detail = "暂时无法规划，将使用已核实的信息"
    return step(label, status, ms, detail, round)


def record(conn, turn, who, status, total, usage, steps, context=None, preview=None):
    run = AgentRun(
        shop_id=who.shop,
        turn_id=turn.id,
        status=status,
        total_ms=total,
        usage={
            k: v
            for k, v in usage.items()
            if k
            in {
                "prompt_tokens",
                "completion_tokens",
                "total_tokens",
                "cached_tokens",
                "input_tokens",
                "output_tokens",
            }
            and type(v) is int
        },
        context=context or {},
    )
    conn.add(run)
    conn.flush()
    for i, s in enumerate(steps):
        safe = step(s["name"], s["status"], s["ms"], s["detail"], s.get("round", 0))
        conn.add(ToolCall(run_id=run.id, ordinal=i, step=safe))
    if preview:
        if not who.customer or preview["tool"] not in TITLES:
            raise ValueError("invalid proposal")
        a = Action(
            run_id=run.id,
            shop_id=who.shop,
            customer_id=who.customer,
            tool=preview["tool"],
            snapshot=preview["snapshot"],
            summary=preview["text"],
            expires_at=utcnow() + timedelta(minutes=5),
        )
        a.action_hash = digest(a)
        conn.add(a)
    conn.flush()
    return run


def traces(conn, runs):
    out = {
        r.id: {
            "id": r.id,
            "status": r.status,
            "total_ms": r.total_ms,
            "usage": r.usage,
            "created_at": iso(r.created_at),
            "steps": [],
        }
        for r in runs
    }
    if out:
        expired = conn.scalars(
            select(Action.run_id).where(
                Action.run_id.in_(out.keys()),
                Action.status == "pending",
                Action.expires_at <= utcnow(),
            )
        )
        for rid in expired:
            out[rid]["status"] = "expired"
        for s in conn.scalars(
            select(ToolCall).where(ToolCall.run_id.in_(out.keys())).order_by(ToolCall.ordinal)
        ):
            out[s.run_id]["steps"].append(s.step)
    return out


def extras(conn, turns, who):
    if not turns:
        return {}
    runs = conn.scalars(
        select(AgentRun).where(
            AgentRun.shop_id == who.shop, AgentRun.turn_id.in_([t.id for t in turns])
        )
    ).all()
    info = traces(conn, runs)
    actions = {
        a.run_id: action_view(a)
        for a in conn.scalars(
            select(Action).where(
                Action.run_id.in_(info.keys()),
                Action.shop_id == who.shop,
                Action.customer_id == who.customer,
            )
        )
    }
    cards = agent_cards.orders(conn, who, runs)
    result = tickets.extras(conn, [t.id for t in turns])
    for r in runs:
        trace = info[r.id]
        trace["usage"] = {}
        trace["steps"] = [
            customer_step(s["name"], s["status"], s["ms"], s.get("round", 0))
            for s in trace["steps"]
        ]
        result[r.turn_id]["trace"] = trace
        if cards.get(r.turn_id):
            result[r.turn_id]["orders"] = cards[r.turn_id]
        if r.id in actions:
            result[r.turn_id]["action"] = actions[r.id]
    return result


def log_decision(conn, a, name, status, detail, start):
    run = conn.get(AgentRun, a.run_id)
    run.status = status
    n = conn.scalar(select(func.count()).select_from(ToolCall).where(ToolCall.run_id == a.run_id))
    conn.add(
        ToolCall(
            run_id=a.run_id,
            ordinal=n,
            step=step(name, status, (monotonic() - start) * 1000, detail),
        )
    )


def decide(who, aid, decision):
    start = monotonic()
    with db.SessionLocal.begin() as conn:
        a = lock_one(
            conn,
            Action,
            Action.id == aid,
            Action.shop_id == who.shop,
            Action.customer_id == who.customer,
        )
        if a.status != "pending":
            return action_view(a)
        if utcnow() >= a.expires_at:
            a.status, a.result = "expired", "确认已过期，请重新发起。"
        elif decision == "dismiss":
            a.status, a.result = "dismissed", "已放弃，没有执行。"
        elif digest(a) != a.action_hash:
            a.status, a.result = "stale", "确认信息已变化，请重新发起。"
        else:
            try:
                with conn.begin_nested():
                    result = (
                        "已提交人工留言。请稍后刷新本会话查看商家回复。"
                        if a.tool == "request_handoff"
                        else agent_tools.execute(conn, who, a.tool, a.snapshot)
                    )
                    if utcnow() >= a.expires_at:
                        raise HTTPException(409, "expired")
                a.status, a.result = "confirmed", result
            except HTTPException as e:
                if e.status_code >= 500:
                    raise
                a.status = "expired" if utcnow() >= a.expires_at else "stale"
                a.result = "操作已过期或业务状态已变化，未执行，请重新查询。"
        a.used_at = utcnow()
        if a.status == "confirmed" and a.tool == "request_handoff":
            tickets.handoff(conn, a)
        log_decision(conn, a, "顾客确认", a.status, "已核对身份和确认状态", start)
        return action_view(a)


def inbox_item(a, username):
    return {
        "id": a.id,
        "created_at": iso(a.used_at),
        "username": username,
        "question": a.snapshot["question"],
        "status": "handled" if a.replied_at else "open",
        "reply": a.reply,
    }


def inbox_filter(shop):
    return (Action.shop_id == shop, Action.tool == "request_handoff", Action.status == "confirmed")


def inbox(conn, shop):
    rows = conn.execute(
        select(Action, Customer.username)
        .join(Customer, Customer.id == Action.customer_id)
        .where(*inbox_filter(shop), Customer.shop_id == shop)
        .order_by(Action.replied_at.is_not(None), Action.used_at.desc())
    )
    links = dict(
        conn.execute(
            select(Ticket.action_id, Ticket.id).where(
                Ticket.shop_id == shop, Ticket.action_id.is_not(None)
            )
        ).all()
    )
    return [{**inbox_item(a, u), "ticket_id": links.get(a.id)} for a, u in rows]


def reply(shop, aid, text, actor):
    start = monotonic()
    with db.SessionLocal.begin() as conn:
        a = lock_one(conn, Action, Action.id == aid, *inbox_filter(shop))
        u = conn.get(Customer, a.customer_id)
        if not u or u.shop_id != shop:
            raise HTTPException(404, "留言不存在")
        if a.replied_at and a.reply != text:
            raise HTTPException(409, "此留言已有回复，请刷新")
        if not a.replied_at:
            t = tickets.handoff(conn, a)
            tickets.change(conn, t, actor, True, "message", text, "legacy-" + a.id)
            a.reply = text
            a.replied_at = utcnow()
            log_decision(conn, a, "商家回复", "ok", "已在原会话答复", start)
        return inbox_item(a, u.username)
