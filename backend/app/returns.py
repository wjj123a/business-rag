"""Whole-order returns and replacement shipments. The order, ledger and ticket commit together."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import Field
from sqlalchemy import select

from . import auth, commerce, return_data
from . import shop_orders as orders
from .db import get_db
from .models import Customer, OrderEvent, ShopOrder
from .return_models import ACTIVE, ReturnCase
from .ticket_safety import safe_note

router = APIRouter()


class Application(orders.Input):
    kind: Literal["return", "exchange"]
    reason: str = Field(min_length=1, max_length=300)
    request_key: str = Field(min_length=32, max_length=36)


class CustomerAction(orders.Input):
    action: Literal["send", "cancel"]


class MerchantAction(orders.Input):
    action: Literal["approve", "reject", "complete"]
    note: str = Field("", max_length=300)
    expected_status: Literal["requested", "approved", "returned"] | None = None


# The two routers accept disjoint action sets. The last state of a retry is safe to return.
TRANSITIONS = {
    "approve": (("requested",), "approved"),
    "reject": (("requested", "returned"), "rejected"),
    "send": (("approved",), "returned"),
    "cancel": (("requested", "approved"), "cancelled"),
    "complete": (("returned",), "completed"),
}


def by_ticket(db, ticket_id):
    return by_tickets(db, [ticket_id]).get(ticket_id)


def by_tickets(db, ticket_ids):
    """The caller supplies IDs of tickets already authorized for this owner or merchant."""
    ids = list(ticket_ids)
    if not ids:
        return {}
    cases = db.scalars(select(ReturnCase).where(ReturnCase.ticket_id.in_(ids))).all()
    return return_data.case_views(db, cases)


def lock_order(db, shop_id, customer_id, order_id):
    orders.lock_one(db, Customer, Customer.id == customer_id, Customer.shop_id == shop_id)
    return orders.lock_one(
        db, ShopOrder, ShopOrder.id == order_id, *orders.scope(shop_id, customer_id)
    )


def shipped(order):
    if order.status not in ("shipped", "completed"):
        raise HTTPException(409, "仅已发货或已收货订单可以申请退换货，请刷新订单状态")


def save(db, case):
    result = return_data.case_view(db, case)
    db.commit()
    return result


@router.post("/store/{code}/orders/{order_id}/returns")
def apply(order_id: str, data: Application, user=Depends(commerce.customer), db=Depends(get_db)):
    from .tickets import create_after_sale

    safe_note(data.reason)
    try:
        key = UUID(data.request_key).hex
    except ValueError as exc:
        raise HTTPException(422, "申请编号格式错误") from exc
    order = lock_order(db, user.shop_id, user.id, order_id)
    previous = db.scalar(
        select(ReturnCase).filter_by(shop_id=user.shop_id, customer_id=user.id, request_key=key)
    )
    if previous:
        if (previous.order_id, previous.kind, previous.reason) != (
            order.id,
            data.kind,
            data.reason,
        ):
            raise HTTPException(409, "申请内容已变化，请核对原申请")
        return return_data.case_view(db, previous)
    shipped(order)
    latest = return_data.latest(db, order)
    if latest and latest.status in ACTIVE:
        raise HTTPException(409, "该订单已有进行中的售后，请刷新查看进度")
    title = return_data.KINDS[data.kind]
    question = f"申请{title}。{data.reason}"
    ticket = create_after_sale(db, user.shop_id, user.id, order.id, question, data.kind)
    db.flush()
    case = ReturnCase(
        shop_id=user.shop_id,
        customer_id=user.id,
        order_id=order.id,
        ticket_id=ticket.id,
        request_key=key,
        kind=data.kind,
        status="requested",
        reason=data.reason,
        amount=order.total if data.kind == "return" else 0,
    )
    db.add(case)
    db.add(OrderEvent(order_id=order.id, status=order.status, note=f"申请{title}，待商家审核"))
    return save(db, case)


def finish(db, order, case):
    lines = return_data.items(db, order.id)
    exchange = case.kind == "exchange"
    if (
        not lines
        or sum(i.price * i.quantity for i in lines) != order.subtotal
        or case.amount != (0 if exchange else order.total)
    ):
        raise HTTPException(409, "订单明细或实付金额已变化，请核对")
    stock = orders.inventory(db, order.shop_id, [i.variant_id for i in lines], lock=True)
    # Verify replacement availability before counting any returned stock as saleable.
    if exchange:
        for line in lines:
            product, variant = stock[line.variant_id]
            orders.check_quantity(product, variant, line.quantity)
            if (line.sku, line.label) != (variant.sku, variant.label):
                raise HTTPException(409, "原商品规格已变，无法按原规格换新")
    for line in lines:
        variant = stock[line.variant_id][1]
        refs = {"order_id": order.id, "case_id": case.id}
        return_data.move(db, order.shop_id, variant, line.quantity, "return_in", **refs)
        if exchange:
            return_data.move(db, order.shop_id, variant, -line.quantity, "replacement_out", **refs)
    if exchange:
        order.status = "shipped"
        return "商家模拟验收通过，原件已回收入库，同规格新件已模拟发货，请在收到后确认收货。"
    return_data.refund(db, order, case.id)
    order.status = "refunded"
    return f"商家模拟验收通过，库存已回补，已按整单实付模拟退款 ¥{order.total / 100:.2f}。"


def advance(db, shop_id, case_id, actor_id, role, action, *, note="", expected=None):
    from .tickets import update_after_sale

    query = select(ReturnCase.customer_id, ReturnCase.order_id).filter_by(
        id=case_id, shop_id=shop_id
    )
    if role == "customer":
        query = query.filter_by(customer_id=actor_id)
    target = db.execute(query).one_or_none()
    if not target:
        raise HTTPException(404, "售后申请不存在")
    order = lock_order(db, shop_id, target.customer_id, target.order_id)
    case = orders.lock_one(
        db,
        ReturnCase,
        ReturnCase.id == case_id,
        ReturnCase.shop_id == shop_id,
        ReturnCase.order_id == order.id,
        ReturnCase.customer_id == order.customer_id,
    )
    sources, destination = TRANSITIONS[action]
    if case.status == destination:
        if role == "merchant" and case.note != note:
            raise HTTPException(409, "此操作已完成，如需补充请在工单留言")
        return return_data.case_view(db, case)
    if case.status not in sources or (expected and case.status != expected):
        raise HTTPException(409, "售后状态已变化，请刷新")
    shipped(order)
    message = return_data.KINDS[case.kind] + " · " + return_data.STATES[destination]
    if action == "reject" and case.status == "returned":
        if expected != "returned":
            raise HTTPException(409, "顾客已寄回，请核对后再处理")
        message += "，原件已模拟退还顾客"
    if action == "complete":
        message = finish(db, order, case)
    case.status = destination
    if role == "merchant":
        case.note = note
    db.add(OrderEvent(order_id=order.id, status=order.status, note=message))
    update_after_sale(
        db,
        case.ticket_id,
        actor_id,
        role,
        message + ("\n" + note if note else ""),
        closed=destination not in ACTIVE,
    )
    return save(db, case)


@router.post("/store/{code}/returns/{case_id}")
def buyer_update(
    case_id: str, data: CustomerAction, user=Depends(commerce.customer), db=Depends(get_db)
):
    return advance(db, user.shop_id, case_id, user.id, "customer", data.action)


@router.post("/merchant/{shop_id}/returns/{case_id}")
def merchant_update(
    case_id: str,
    data: MerchantAction,
    shop=Depends(commerce.managed_shop),
    admin=Depends(auth.admin),
    db=Depends(get_db),
):
    safe_note(data.note)
    if data.action == "reject" and not data.note:
        raise HTTPException(422, "请填写驳回原因")
    return advance(
        db,
        shop.id,
        case_id,
        admin.id,
        "merchant",
        data.action,
        note=data.note,
        expected=data.expected_status,
    )
