"""Only the signed-in owner can consume a proposed action. Merchants see bounded traces."""

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select

from . import agent_store as store
from . import auth, commerce, db, guide, guide_evidence
from .models import AgentRun
from .shop_orders import Input
from .ticket_safety import safe_note

router = APIRouter()
customer = APIRouter(prefix="/store/{code}/guide")
merchant = APIRouter(prefix="/merchant/{shop_id}/guide")


def signed(who=Depends(guide.owner)):
    if not who.customer:
        raise HTTPException(401, "请先登录商城")
    return who


class Preference(Input):
    preference: str = Field(max_length=120)


class Decision(Input):
    decision: Literal["confirm", "dismiss"]


class Reply(Input):
    reply: str = Field(min_length=1, max_length=500)


@customer.get("/memory")
def memory(who=Depends(signed), conn=Depends(db.get_db)):
    return store.preference(conn, who)


@customer.put("/memory")
def update(data: Preference, who=Depends(signed)):
    safe_note(data.preference)
    if not guide_evidence.safe_question(data.preference):
        raise HTTPException(422, "请只记录选购偏好，移除联系方式、证件号码和密钥")
    return store.save_preference(who, data.preference)


@customer.post("/actions/{aid}")
def decide(aid: str, data: Decision, who=Depends(signed)):
    return store.decide(who, aid, data.decision)


@merchant.get("/runs")
def runs(shop=Depends(commerce.managed_shop), conn=Depends(db.get_db)):
    rows = conn.scalars(
        select(AgentRun)
        .where(AgentRun.shop_id == shop.id)
        .order_by(AgentRun.created_at.desc(), AgentRun.id.desc())
        .limit(50)
    ).all()
    return list(store.traces(conn, rows).values())


@merchant.get("/handoffs")
def handoffs(shop=Depends(commerce.managed_shop), conn=Depends(db.get_db)):
    return store.inbox(conn, shop.id)


@merchant.post("/handoffs/{aid}")
def answer(aid: str, data: Reply, shop=Depends(commerce.managed_shop), user=Depends(auth.admin)):
    if not guide_evidence.safe_question(data.reply):
        raise HTTPException(422, "请移除联系方式、证件号码和密钥")
    return store.reply(shop.id, aid, data.reply, user.id)


router.include_router(customer)
router.include_router(merchant)
