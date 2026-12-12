"""Release expired reservations through the same locked transition as cancellation."""

import logging

from fastapi import HTTPException
from sqlalchemy import select

from .db import SessionLocal
from .models import ShopOrder, utcnow
from .shop_orders import PAYMENT_WINDOW, transition


def expire_pending(factory=SessionLocal, limit=100):
    with factory() as db:
        candidates = db.execute(
            select(ShopOrder.shop_id, ShopOrder.id, ShopOrder.customer_id)
            .where(
                ShopOrder.status == "pending",
                ShopOrder.created_at <= utcnow() - PAYMENT_WINDOW,
            )
            .order_by(ShopOrder.created_at, ShopOrder.id)
            .limit(limit)
        ).all()
    for shop_id, order_id, customer_id in candidates:
        # Each checkout has a fixed deadline. Recheck state under the customer
        # and order locks so a concurrent payment/cancel can never restore twice.
        try:
            with factory() as db:
                transition(
                    db,
                    shop_id,
                    order_id,
                    "cancel",
                    customer_id,
                    note="超过 30 分钟未支付，订单已关闭，库存已归还",
                )
        except HTTPException as error:
            if error.status_code != 409:
                logging.getLogger(__name__).exception("关闭超时订单失败 %s", order_id)
