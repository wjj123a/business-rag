"""Buyer-only projections. Never serialize an action snapshot or reuse an old order quote."""

import re
from datetime import UTC

from sqlalchemy import func, select

from .agent_trade import STATUS
from .models import OrderEvent, OrderItem, ShopOrder
from .return_models import ReturnCase
from .shop_orders import scope


def review(action):
    """Expose just the figures from the immutable confirmation, not internal IDs."""
    s = action.snapshot
    if action.tool == "add_to_cart":
        return {
            "kind": "cart",
            "before": s["old"],
            "quantity": s["quantity"],
            "unit_price": s["price"],
            "total": (s["old"] + s["quantity"]) * s["price"],
        }
    if action.tool in ("cancel_order", "refund_order", "confirm_receipt"):
        return {
            "kind": "order",
            "tail": s["order_id"][-8:],
            "status": s["status"],
            "total": s["total"],
        }
    return None


def orders(conn, who, runs):
    """Resolve the selected tool results again at read time, in a fixed number of queries."""
    if not who.customer:
        return {}
    refs = {}
    for run in runs:
        if run.shop_id != who.shop or run.status not in (
            "ok",
            "confirm",
            "confirmed",
            "dismissed",
            "expired",
            "stale",
        ):
            continue
        keys = run.context.get("order_ids") or [run.context.get("order_id")]
        tails = [t for t in keys[:8] if isinstance(t, str) and re.fullmatch("[a-f0-9]{8}", t)]
        if tails:
            refs[run.turn_id] = tails
    if not refs:
        return {}
    tails = {tail for group in refs.values() for tail in group}
    suffix = func.substr(ShopOrder.id, func.length(ShopOrder.id) - 7, 8)
    rows = conn.execute(
        select(ShopOrder.id, ShopOrder.status, ShopOrder.total, ShopOrder.created_at).where(
            *scope(who.shop, who.customer), suffix.in_(tails)
        )
    )
    # A rare tail collision must never bind a prior conversation to another purchase.
    unique = {}
    for order in rows:
        tail = order.id[-8:]
        unique[tail] = None if tail in unique else order
    cards = {
        order.id: {
            "tail": tail,
            "status": order.status,
            "total": order.total,
            "created_at": order.created_at.replace(tzinfo=UTC).isoformat(),
            "items": [],
            "events": [],
            "after_sale": None,
        }
        for tail, order in unique.items()
        if order is not None
    }
    if not cards:
        return {}
    ids = list(cards)
    for item in conn.execute(
        select(
            OrderItem.order_id, OrderItem.name, OrderItem.label, OrderItem.quantity, OrderItem.image
        )
        .where(OrderItem.order_id.in_(ids))
        .order_by(OrderItem.created_at, OrderItem.id)
    ):
        cards[item.order_id]["items"].append(
            {"name": item.name, "label": item.label, "quantity": item.quantity, "image": item.image}
        )
    for event in conn.execute(
        select(OrderEvent.order_id, OrderEvent.status, OrderEvent.created_at)
        .where(OrderEvent.order_id.in_(ids), OrderEvent.status.in_(STATUS.keys()))
        .order_by(OrderEvent.created_at, OrderEvent.id)
    ):
        events = cards[event.order_id]["events"]
        if not events or events[-1]["status"] != event.status:
            events.append(
                {
                    "status": event.status,
                    "created_at": event.created_at.replace(tzinfo=UTC).isoformat(),
                }
            )
    for case in conn.execute(
        select(ReturnCase.order_id, ReturnCase.kind, ReturnCase.status)
        .where(
            ReturnCase.shop_id == who.shop,
            ReturnCase.customer_id == who.customer,
            ReturnCase.order_id.in_(ids),
        )
        .order_by(ReturnCase.created_at.desc(), ReturnCase.id.desc())
    ):
        if cards[case.order_id]["after_sale"] is None:
            cards[case.order_id]["after_sale"] = {"kind": case.kind, "status": case.status}
    by_tail = {card["tail"]: card for card in cards.values()}
    return {tid: [by_tail[t] for t in group if t in by_tail] for tid, group in refs.items()}
