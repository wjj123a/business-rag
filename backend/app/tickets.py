"""One service thread per turn or after-sale request. No private thread enters RAG."""

import hashlib
import re
from collections import defaultdict
from datetime import UTC

from fastapi import HTTPException
from sqlalchemy import select

from .models import (
    ActionConfirmation,
    AgentRun,
    CustomerTurn,
    Feedback,
    Ticket,
    TicketMessage,
    User,
    utcnow,
)
from .shop_orders import lock_one
from .ticket_safety import redact, safe_note

AFTER = {"return", "exchange"}


def iso(t):
    return t.replace(tzinfo=UTC).isoformat()


def add(db, t, role, text, event, actor=None, key=None, digest=None):
    t.updated_at = utcnow()
    db.add(
        TicketMessage(
            ticket_id=t.id,
            role=role,
            text=text,
            event=event,
            actor_id=actor,
            request_key=key,
            digest=digest,
        )
    )
    db.flush()


def create_after_sale(db, shop_id, customer_id, order_id, question, kind):
    t = Ticket(shop_id=shop_id, owner_key="c:" + customer_id, kind=kind, question=redact(question))
    db.add(t)
    db.flush()
    add(db, t, "system", "已提交模拟售后申请，请在订单详情查看进度。", "created")
    return t


def update_after_sale(db, ticket_id, actor_id, actor_role, text, closed):
    t = lock_one(db, Ticket, Ticket.id == ticket_id)
    if t.kind not in AFTER:
        raise HTTPException(409, "售后记录不匹配")
    if actor_role == "merchant":
        t.assignee_id = actor_id
    t.status = "resolved" if closed else "active"
    add(db, t, "system", text, "after_sale", actor_id)


def open_turn(db, turn, kind):
    # The caller owns the turn lock, including before a handoff and during feedback.
    t = db.scalar(select(Ticket).filter_by(turn_id=turn.id))
    if t:
        return lock_one(db, Ticket, Ticket.id == t.id)
    t = Ticket(
        shop_id=turn.shop_id,
        owner_key=turn.owner_key,
        turn_id=turn.id,
        kind=kind,
        question=redact(turn.question),
    )
    db.add(t)
    db.flush()
    labels = {
        "unknown": "公开资料不足，已请商家补充。",
        "failure": "本次查询未完成，已请商家跟进。",
        "negative": "已收到未解决反馈。",
        "handoff": "已转交本店人工处理。",
    }
    add(db, t, "system", labels[kind], "created")
    return t


def automatic(db, turn, outcome):
    from .guide_recall import PRIVATE

    if turn.mode == "unknown" and not PRIVATE.search(turn.question):
        open_turn(db, turn, "unknown")
    elif outcome and outcome.status == "error":
        open_turn(db, turn, "failure")
    elif turn.mode == "model" and re.search(
        r"没有(?:找到|提供|明确|足够)|资料(?:中)?未(?:说明|提及|提供)|无法(?:确认|确定|核实)",
        turn.answer,
    ):
        open_turn(db, turn, "unknown")


def reopen(t):
    if t.status == "resolved":
        t.reopened = True
    t.confirmed = False
    t.status = "active" if t.assignee_id else "open"


def handoff(db, a):
    run = db.get(AgentRun, a.run_id)
    turn = lock_one(
        db,
        CustomerTurn,
        CustomerTurn.id == run.turn_id,
        CustomerTurn.shop_id == a.shop_id,
        CustomerTurn.owner_key == "c:" + a.customer_id,
    )
    t = open_turn(db, turn, "handoff")
    if not t.action_id:
        if t.kind != "handoff":
            add(db, t, "system", "顾客已确认转人工。", "handoff")
        t.action_id = a.id
        reopen(t)
        if a.reply:
            t.status = "waiting"
            add(db, t, "merchant", a.reply, "reply")
    return t


def backfill(db):
    exists = select(Ticket.id).where(Ticket.action_id == ActionConfirmation.id).exists()
    rows = db.scalars(
        select(ActionConfirmation)
        .where(
            ActionConfirmation.tool == "request_handoff",
            ActionConfirmation.status == "confirmed",
            ~exists,
        )
        .with_for_update()
    ).all()
    for a in rows:
        t = handoff(db, a)
        if t.kind == "handoff":
            t.created_at = a.used_at or a.created_at
            t.updated_at = a.replied_at or t.created_at
            for m in db.scalars(select(TicketMessage).filter_by(ticket_id=t.id)):
                m.created_at = t.updated_at if m.role == "merchant" else t.created_at
    return len(rows)


def feedback_view(row):
    return {"rating": row.rating, "reason": row.reason} if row else None


def feedback(db, who, tid, rating, reason):
    safe_note(reason)
    turn = lock_one(
        db,
        CustomerTurn,
        CustomerTurn.id == tid,
        CustomerTurn.owner_key == who.key,
        CustomerTurn.shop_id == who.shop,
        CustomerTurn.mode != "pending",
    )
    if db.scalar(
        select(ActionConfirmation.id)
        .join(AgentRun)
        .where(
            AgentRun.turn_id == tid,
            ActionConfirmation.tool == "request_handoff",
            ActionConfirmation.status != "confirmed",
        )
    ):
        raise HTTPException(409, "请先确认是否转交这条留言")
    f = db.scalar(select(Feedback).filter_by(turn_id=tid))
    if f and (f.rating, f.reason) == (rating, reason):
        return
    if not f:
        f = Feedback(turn_id=tid)
        db.add(f)
    f.rating, f.reason, f.updated_at = rating, reason, utcnow()
    if rating == "down":
        t = open_turn(db, turn, "negative")
        reopen(t)
        add(db, t, "customer", "未解决" + (" · " + reason if reason else ""), "negative", who.key)
    db.flush()


def locked(db, shop, tid, owner=None):
    filters = [Ticket.id == tid, Ticket.shop_id == shop]
    if owner is not None:
        filters.append(Ticket.owner_key == owner)
    return lock_one(db, Ticket, *filters)


def change(db, t, actor, merchant, action, text, key):
    safe_note(text)
    digest = hashlib.sha256(repr((actor, merchant, action, text)).encode()).hexdigest()
    prev = db.scalar(select(TicketMessage).filter_by(ticket_id=t.id, request_key=key))
    if prev:
        if prev.digest != digest:
            raise HTTPException(409, "请求编号已使用，请刷新工单")
        return
    if merchant and t.status == "resolved" and action != "reopen":
        raise HTTPException(409, "请先重新打开工单")
    if not merchant and action == "resolve" and t.confirmed:
        return
    if action == "message" and not text:
        raise HTTPException(422, "请填写留言")
    if action != "message" and not (merchant and action == "resolve") and text:
        raise HTTPException(422, "该操作不接受留言")
    if t.kind in AFTER:
        allowed = (
            (not merchant and action == "resolve")
            if t.status == "resolved"
            else action in ("claim", "message")
        )
        if not allowed:
            raise HTTPException(409, "售后进度请通过订单操作更新")
    if merchant:
        t.assignee_id = actor
    role = "system"
    if action == "resolve":
        t.status = "resolved"
        t.confirmed = not merchant or t.confirmed
        msg = "商家已结案，仍可确认或继续留言。" if merchant else "顾客已确认解决。"
        if merchant and text:
            add(db, t, "merchant", text, "reply", actor)
    elif action == "claim":
        t.status = "active"
        msg = "商家已接管此工单。请在这里继续与人工沟通。"
    elif action == "reopen":
        if t.status != "resolved":
            raise HTTPException(409, "工单仍在处理中")
        reopen(t)
        msg = "商家已重新打开工单。"
    else:
        reopen(t)
        if merchant and t.kind not in AFTER:
            t.status = "waiting"
        role = "merchant" if merchant else "customer"
        msg = text
    add(db, t, role, msg, action, actor, key, digest)


def views(db, rows, admin=False):
    rows = list(rows)
    if not rows:
        return []
    messages = defaultdict(list)
    for m in db.scalars(
        select(TicketMessage)
        .where(TicketMessage.ticket_id.in_([t.id for t in rows]))
        .order_by(TicketMessage.created_at, TicketMessage.id)
    ):
        messages[m.ticket_id].append(
            {"role": m.role, "text": m.text, "created_at": iso(m.created_at)}
        )
    people, turns, ratings = {}, {}, {}
    if admin:
        ids = [t.turn_id for t in rows if t.turn_id]
        people = dict(
            db.execute(
                select(User.id, User.username).where(User.id.in_([t.assignee_id for t in rows]))
            ).all()
        )
        turns = {t.id: t for t in db.scalars(select(CustomerTurn).where(CustomerTurn.id.in_(ids)))}
        ratings = {
            f.turn_id: f for f in db.scalars(select(Feedback).where(Feedback.turn_id.in_(ids)))
        }
    sales = {}
    sale_ids = [t.id for t in rows if t.kind in AFTER]
    if sale_ids:
        from .returns import by_tickets

        sales = by_tickets(db, sale_ids)
    pool = None
    result = []
    for t in rows:
        sale = sales.get(t.id)
        out = {
            "id": t.id,
            "kind": t.kind,
            "status": t.status,
            "question": t.question,
            "created_at": iso(t.created_at),
            "updated_at": iso(t.updated_at),
            "confirmed": t.confirmed,
            "messages": messages[t.id],
            "after_sale": sale,
        }
        if admin:
            turn = turns.get(t.turn_id)
            # Never copy private transaction answers or an entire conversation to the queue.
            answer = (
                redact(turn.answer)
                if turn and turn.mode in ("model", "fallback", "unknown")
                else ""
            )
            if turn and turn.mode in ("model", "fallback"):
                from . import guide_evidence

                if pool is None:
                    pool = guide_evidence.inventory(db, t.shop_id)
                if guide_evidence.restore(pool, turn.evidence) is None:
                    answer = ""
            out.update(
                assignee=people.get(t.assignee_id),
                feedback=feedback_view(ratings.get(t.turn_id)),
                answer=answer,
                turn_id=t.turn_id,
                product_id=turn.current_id if turn else None,
            )
        result.append(out)
    return result


def extras(db, ids):
    ratings = {f.turn_id: f for f in db.scalars(select(Feedback).where(Feedback.turn_id.in_(ids)))}
    rows = db.scalars(select(Ticket).where(Ticket.turn_id.in_(ids))).all()
    linked = {t.turn_id: v for t, v in zip(rows, views(db, rows), strict=True)}
    return {
        tid: {"ticket": linked.get(tid), "feedback": feedback_view(ratings.get(tid))} for tid in ids
    }
