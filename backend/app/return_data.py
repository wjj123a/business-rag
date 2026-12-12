"""Shared order projections and ledger writes. All changes use the caller's transaction."""

from collections import defaultdict
from datetime import UTC

from fastapi import HTTPException
from sqlalchemy import select

from .models import OrderItem
from .return_models import ACTIVE, RefundRecord, ReturnCase, StockMovement

KINDS = {"return": "整单退货", "exchange": "同规格整单换新"}
STATES = {
    "requested": "待商家审核",
    "approved": "已同意，待顾客模拟寄回",
    "returned": "已模拟寄回，待商家验收",
    "completed": "已完成",
    "rejected": "已驳回",
    "cancelled": "顾客已撤销",
}


def latest(db, order):
    return db.scalar(
        select(ReturnCase)
        .filter_by(shop_id=order.shop_id, customer_id=order.customer_id, order_id=order.id)
        .order_by(ReturnCase.created_at.desc(), ReturnCase.id.desc())
        .limit(1)
    )


def receipt_version(db, order):
    """A replacement shipment invalidates a preview issued for the previous shipment."""
    case = latest(db, order)
    if case and case.status in ACTIVE:
        raise HTTPException(409, "此订单正在办理售后，请在订单详情查看进度，结束后再确认收货")
    return case.id if case else None


def summary(case):
    if case is None:
        return ""
    return f"最近售后为{KINDS[case.kind]}，{STATES[case.status]}。详情请到「我的订单」查看。"


def items(db, order_id):
    return db.scalars(
        select(OrderItem).filter_by(order_id=order_id).order_by(OrderItem.created_at, OrderItem.id)
    ).all()


def view(case, order_items):
    return {
        "id": case.id,
        "ticket_id": case.ticket_id,
        "order_id": case.order_id,
        "kind": case.kind,
        "status": case.status,
        "reason": case.reason,
        "amount": case.amount,
        "note": case.note,
        "created_at": case.created_at.replace(tzinfo=UTC).isoformat(),
        "items": [
            {k: line[k] for k in ("sku", "name", "label", "quantity")} for line in order_items
        ],
    }


def case_views(db, cases):
    if not cases:
        return {}
    query = (
        select(
            OrderItem.order_id, OrderItem.sku, OrderItem.name, OrderItem.label, OrderItem.quantity
        )
        .where(OrderItem.order_id.in_([c.order_id for c in cases]))
        .order_by(OrderItem.created_at, OrderItem.id)
    )
    grouped = defaultdict(list)
    for line in db.execute(query).mappings():
        grouped[line["order_id"]].append(line)
    return {c.ticket_id: view(c, grouped[c.order_id]) for c in cases}


def case_view(db, case):
    # A newly added case obtains its ID and timestamp on flush.
    db.flush()
    return case_views(db, [case])[case.ticket_id]


def attach(db, shop_id, orders):
    """Attach the most recent case to each authorized order without one query per order."""
    query = (
        select(ReturnCase)
        .where(ReturnCase.shop_id == shop_id, ReturnCase.order_id.in_(orders.keys()))
        .order_by(ReturnCase.created_at.desc(), ReturnCase.id.desc())
    )
    for case in db.scalars(query):
        order = orders[case.order_id]
        if order["after_sale"] is None:
            order["after_sale"] = view(case, order["items"])


def move(db, shop_id, variant, delta, reason, *, order_id=None, case_id=None):
    """Caller already holds the parent product lock. Keep each balance in the same commit."""
    if delta == 0:
        return
    if variant.stock + delta < 0:
        raise HTTPException(409, "库存不足，请刷新后重试")
    variant.stock += delta
    db.add(
        StockMovement(
            shop_id=shop_id,
            variant_id=variant.id,
            order_id=order_id,
            case_id=case_id,
            reason=reason,
            delta=delta,
            balance=variant.stock,
        )
    )


def refund(db, order, case_id=None):
    db.add(
        RefundRecord(shop_id=order.shop_id, order_id=order.id, case_id=case_id, amount=order.total)
    )
