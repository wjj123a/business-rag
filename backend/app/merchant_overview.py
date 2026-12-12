"""Read-only shop metrics. Days are Beijing calendar days, stored timestamps are UTC."""

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy import Date, cast, distinct, func, select, type_coerce

from .commerce import managed_shop
from .db import get_db
from .models import (
    CustomerSession,
    CustomerTurn,
    OrderItem,
    Product,
    ProductVariant,
    ShopOrder,
    Ticket,
    utcnow,
)

router = APIRouter(prefix="/merchant/{shop_id}/overview")
OFFSET = timedelta(hours=8)
NET_SALES = {"paid", "shipped", "completed"}
PAGE_SIZE = 10


def snapshot(db=Depends(get_db)):
    # Run before managed_shop so its authorization check and all subsequent reads share
    # this request's snapshot. get_db closes the transaction after the response.
    dialect = db.get_bind().dialect.name
    if dialect == "sqlite":
        # Python's default SQLite transaction mode does not start a transaction for SELECT.
        connection = db.connection()
        if not connection.connection.driver_connection.in_transaction:
            connection.exec_driver_sql("BEGIN")
    elif dialect == "postgresql":
        db.connection(
            execution_options={"isolation_level": "REPEATABLE READ", "postgresql_readonly": True}
        )
    return db


@dataclass(frozen=True)
class Period:
    start: date
    end: date
    updated_at: datetime

    def includes(self, column):
        # Keep the timestamp column unmodified in WHERE so range indexes can be used.
        lower = datetime.combine(self.start, time.min) - OFFSET
        upper = datetime.combine(self.end + timedelta(days=1), time.min) - OFFSET
        return (column >= lower) & (column < upper)


def period(response: Response, start: str | None = None, end: str | None = None):
    now = utcnow()
    today = (now + OFFSET).date()
    if start is None and end is None:
        first, last = today - timedelta(days=6), today
    else:
        try:
            first, last = date.fromisoformat(start or ""), date.fromisoformat(end or "")
        except ValueError:
            raise HTTPException(422, "请同时提供 YYYY-MM-DD 格式的起止日期。") from None
        if start != first.isoformat() or end != last.isoformat() or first == date.min:
            raise HTTPException(422, "请使用有效的 YYYY-MM-DD 日期。")
        if first > last or last > today or (last - first).days >= 90:
            raise HTTPException(422, "请选择截至今天、不超过 90 天的有效日期范围。")
    response.headers["Cache-Control"] = "private, no-store"
    return Period(first, last, now.replace(tzinfo=UTC))


def local_day(db, column):
    if db.get_bind().dialect.name == "sqlite":
        # SQLite rounds fractions to milliseconds, potentially moving a turn into tomorrow.
        return type_coerce(func.date(func.substr(column, 1, 19), "+8 hours"), Date)
    return cast(column + OFFSET, Date)


def activity(shop_id, span):
    """The overview and its drill-down share the same eligible turns and scope."""
    return (
        select(
            CustomerTurn.session_id.label("id"),
            CustomerTurn.created_at.label("at"),
            CustomerSession.customer_id.is_(None).label("guest"),
        )
        .join(CustomerSession, CustomerSession.id == CustomerTurn.session_id)
        .where(
            CustomerSession.shop_id == shop_id,
            CustomerTurn.shop_id == shop_id,
            CustomerTurn.mode != "pending",
            span.includes(CustomerTurn.created_at),
        )
        .subquery()
    )


def tasks(db, shop_id):
    # The queue, unlike the trend, includes unfinished work from before the chosen period.
    sold = (
        select(Product.id)
        .join(ProductVariant)
        .where(Product.shop_id == shop_id, Product.active)
        .group_by(Product.id)
        .having(func.sum(ProductVariant.stock) == 0)
    )
    paid = select(func.count()).where(ShopOrder.shop_id == shop_id, ShopOrder.status == "paid")
    opened = select(func.count()).where(Ticket.shop_id == shop_id, Ticket.status == "open")
    return (
        db.execute(
            select(
                paid.scalar_subquery().label("paid"),
                opened.scalar_subquery().label("open"),
                select(func.count()).select_from(sold.subquery()).scalar_subquery().label("sold"),
            )
        )
        .mappings()
        .one()
    )


def recent_orders(db, filters):
    # Only the first item snapshot and total quantity are needed. Never load delivery details.
    rows = db.execute(
        select(ShopOrder.id, ShopOrder.created_at, ShopOrder.status, ShopOrder.total)
        .where(*filters)
        .order_by(ShopOrder.created_at.desc(), ShopOrder.id)
        .limit(5)
    )
    orders = {
        row.id: {
            "id": row.id,
            "created_at": row.created_at.replace(tzinfo=UTC),
            "status": row.status,
            "total": row.total,
            "item_name": "",
            "image": "",
            "quantity": 0,
        }
        for row in rows
    }
    if orders:
        for item in db.execute(
            select(OrderItem.order_id, OrderItem.name, OrderItem.image, OrderItem.quantity)
            .where(OrderItem.order_id.in_(orders.keys()))
            .order_by(OrderItem.created_at, OrderItem.id)
        ):
            order = orders[item.order_id]
            if not order["quantity"]:
                order.update(item_name=item.name, image=item.image)
            order["quantity"] += item.quantity
    return list(orders.values())


@router.get("")
def overview(db=Depends(snapshot), shop=Depends(managed_shop), span=Depends(period)):
    trend = {}
    for i in range((span.end - span.start).days + 1):
        day = span.start + timedelta(days=i)
        trend[day] = {"date": day, "sales_cents": 0, "refund_cents": 0, "orders": 0, "sessions": 0}

    filters = (ShopOrder.shop_id == shop.id, span.includes(ShopOrder.created_at))
    order_day = local_day(db, ShopOrder.created_at)
    paid_orders = refunded_orders = 0
    # Count each order once. OrderItem and OrderEvent joins would multiply its amount.
    for day, status, count, amount in db.execute(
        select(order_day, ShopOrder.status, func.count(), func.sum(ShopOrder.total))
        .where(*filters)
        .group_by(order_day, ShopOrder.status)
    ):
        trend[day]["orders"] += count
        if status in NET_SALES:
            paid_orders += count
            trend[day]["sales_cents"] += int(amount)
        elif status == "refunded":
            refunded_orders += count
            trend[day]["refund_cents"] += int(amount)

    turns = activity(shop.id, span)
    turn_day = local_day(db, turns.c.at)
    count_sessions = func.count(distinct(turns.c.id))
    for day, count in db.execute(select(turn_day, count_sessions).group_by(turn_day)):
        trend[day]["sessions"] = count
    return {
        "shop": {"id": shop.id, "name": shop.name, "code": shop.code},
        "start": span.start,
        "end": span.end,
        "updated_at": span.updated_at,
        "sales_cents": sum(row["sales_cents"] for row in trend.values()),
        "orders": sum(row["orders"] for row in trend.values()),
        "paid_orders": paid_orders,
        "refunded_orders": refunded_orders,
        "refund_cents": sum(row["refund_cents"] for row in trend.values()),
        "sessions": db.scalar(select(count_sessions)),
        "tasks": tasks(db, shop.id),
        "trend": list(trend.values()),
        "recent": recent_orders(db, filters),
    }


@router.get("/sessions")
def sessions(
    db=Depends(snapshot),
    shop=Depends(managed_shop),
    span=Depends(period),
    page: int = Query(1, ge=1, le=2_147_483_647),
):
    turns = activity(shop.id, span)
    last_at = func.max(turns.c.at).label("last_at")
    rows = db.execute(
        select(turns.c.id, last_at, func.count().label("turns"), turns.c.guest)
        .group_by(turns.c.id, turns.c.guest)
        .order_by(last_at.desc(), turns.c.id)
        .offset((page - 1) * PAGE_SIZE)
        .limit(PAGE_SIZE)
    )
    return {
        "total": db.scalar(select(func.count(distinct(turns.c.id)))),
        "items": [
            {
                "id": row.id,
                "last_at": row.last_at.replace(tzinfo=UTC),
                "turns": row.turns,
                "guest": row.guest,
            }
            for row in rows
        ],
    }
