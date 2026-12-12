"""Customers see their own threads. Only this shop's administrators may review knowledge."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import Field
from sqlalchemy import select

from . import auth, commerce, db, guide, tickets
from . import knowledge_loop as knowledge
from .models import ActionConfirmation, Ticket
from .shop_orders import Input, lock_one

router = APIRouter()
customer = APIRouter(prefix="/store/{code}/guide")
merchant = APIRouter(prefix="/merchant/{shop_id}/guide")


class Rating(Input):
    rating: Literal["up", "down"]
    reason: str = Field("", max_length=200)


class Update(Input):
    action: Literal["message", "resolve"]
    text: str = Field("", max_length=600)
    request_key: str = Field(min_length=36, max_length=36, pattern=r"^[a-fA-F0-9-]+$")


class StaffUpdate(Update):
    action: Literal["claim", "message", "resolve", "reopen"]


class Draft(Input):
    title: str = Field(min_length=1, max_length=120)
    text: str = Field(min_length=1, max_length=1200)
    product_id: str | None = Field(None, max_length=64)


class Review(Input):
    action: Literal["publish", "reject", "withdraw"]
    reviewed: bool = False
    note: str = Field("", max_length=300)


def queue(conn, shop, owner=None, tid=None):
    q = select(Ticket).where(Ticket.shop_id == shop)
    if owner is not None:
        q = q.where(Ticket.owner_key == owner)
    if tid:
        q = q.where(Ticket.id == tid)
    rows = tickets.views(
        conn, conn.scalars(q.order_by(Ticket.updated_at.desc())), admin=owner is None
    )
    if tid and not rows:
        raise HTTPException(404, "工单不存在")
    return rows[0] if tid else rows


@customer.put("/turns/{tid}/feedback")
def rate(tid: str, data: Rating, who=Depends(guide.owner), conn=Depends(db.get_db)):
    tickets.feedback(conn, who, tid, data.rating, data.reason)
    result = tickets.extras(conn, [tid])[tid]
    conn.commit()
    return result


@customer.get("/tickets")
def mine(who=Depends(guide.owner), conn=Depends(db.get_db)):
    return queue(conn, who.shop, who.key)


@customer.get("/tickets/{tid}")
def detail(tid: str, who=Depends(guide.owner), conn=Depends(db.get_db)):
    return queue(conn, who.shop, who.key, tid)


def modify(conn, tid, shop, actor, data, merchant):
    try:
        key = str(UUID(data.request_key))
    except ValueError:
        raise HTTPException(422, "请求编号无效") from None
    action = None
    if merchant and data.text:
        aid = conn.scalar(select(Ticket.action_id).filter_by(id=tid, shop_id=shop))
        if aid:
            action = lock_one(
                conn,
                ActionConfirmation,
                ActionConfirmation.id == aid,
                ActionConfirmation.shop_id == shop,
            )
    t = tickets.locked(conn, shop, tid, None if merchant else actor)
    tickets.change(conn, t, actor, merchant, data.action, data.text, key)
    if action and not action.replied_at:
        from time import monotonic

        from .agent_store import log_decision

        action.reply, action.replied_at = data.text, t.updated_at
        log_decision(conn, action, "商家回复", "ok", "已在工单中答复", monotonic())
    result = tickets.views(conn, [t], admin=merchant)[0]
    conn.commit()
    return result


@customer.post("/tickets/{tid}")
def follow(tid: str, data: Update, who=Depends(guide.owner), conn=Depends(db.get_db)):
    return modify(conn, tid, who.shop, who.key, data, False)


@merchant.get("/tickets")
def all_tickets(shop=Depends(commerce.managed_shop), conn=Depends(db.get_db)):
    return queue(conn, shop.id)


@merchant.get("/tickets/{tid}")
def inspect_ticket(tid: str, shop=Depends(commerce.managed_shop), conn=Depends(db.get_db)):
    return queue(conn, shop.id, tid=tid)


@merchant.post("/tickets/{tid}")
def handle(
    tid: str,
    data: StaffUpdate,
    shop=Depends(commerce.managed_shop),
    user=Depends(auth.admin),
    conn=Depends(db.get_db),
):
    return modify(conn, tid, shop.id, user.id, data, True)


@merchant.get("/ticket-stats")
def stats(days: int = Query(7), shop=Depends(commerce.managed_shop), conn=Depends(db.get_db)):
    if days not in (0, 7, 30):
        raise HTTPException(422, "请选择近七天、近三十天或全部")
    return knowledge.stats(conn, shop.id, days)


@merchant.get("/candidates")
def candidates(shop=Depends(commerce.managed_shop), conn=Depends(db.get_db)):
    return knowledge.views(conn, shop.id)


@merchant.post("/tickets/{tid}/candidates", status_code=201)
def draft(
    tid: str,
    data: Draft,
    shop=Depends(commerce.managed_shop),
    user=Depends(auth.admin),
    conn=Depends(db.get_db),
):
    c = knowledge.submit(conn, shop.id, tid, user.id, data)
    result = knowledge.views(conn, shop.id, c.id)[0]
    conn.commit()
    return result


@merchant.post("/candidates/{cid}")
def review(
    cid: str,
    data: Review,
    shop=Depends(commerce.managed_shop),
    user=Depends(auth.admin),
    conn=Depends(db.get_db),
):
    c = knowledge.review(conn, shop.id, cid, user.id, data)
    result = knowledge.views(conn, shop.id, c.id)[0]
    conn.commit()
    return result


router.include_router(customer)
router.include_router(merchant)
