"""Shared checkout, inventory and simulated fulfillment rules.

Every inventory writer locks owning products in ID order. Customer writes first
serialize on the customer for cart consistency, first-order pricing and retries.
"""

from datetime import UTC, timedelta
from hashlib import sha256

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy import false, select, update

from . import return_data
from .models import (
    CartItem,
    Customer,
    OrderEvent,
    OrderItem,
    Product,
    ProductVariant,
    ShopOrder,
    utcnow,
)

PAYMENT_WINDOW = timedelta(minutes=30)


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, str_strip_whitespace=True)

    @model_validator(mode="after")
    def valid_text(self):
        if any(isinstance(value, str) and "\x00" in value for value in vars(self).values()):
            raise ValueError("请移除无效字符")
        return self


class Line(Input):
    variant_id: str = Field(min_length=1, max_length=64)
    quantity: int = Field(ge=1, le=20)


class Quote(Input):
    items: list[Line] = Field(min_length=1, max_length=30)
    use_coupon: bool

    @model_validator(mode="after")
    def unique_items(self):
        if len({i.variant_id for i in self.items}) != len(self.items):
            raise ValueError("请合并相同规格")
        return self


class Checkout(Quote):
    recipient: str = Field(min_length=1, max_length=40)
    address: str = Field(min_length=1, max_length=160)
    request_key: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")
    expected_total: int = Field(ge=0)
    from_cart: bool


def lock_one(db, model, *conditions):
    if db.get_bind().dialect.name == "sqlite":
        # SQLite ignores FOR UPDATE. Acquire its writer lock before re-reading state.
        db.execute(
            update(model)
            .where(false())
            .values(id=model.id)
            .execution_options(synchronize_session=False)
        )
    row = db.scalar(
        select(model).where(*conditions).with_for_update().execution_options(populate_existing=True)
    )
    if row is None:
        raise HTTPException(404, "记录不存在")
    return row


def inventory(db, shop_id, ids, *, lock):
    if lock:
        # Lock SKU parents separately before reading prices, availability or stock.
        # All writers, including merchant edits and refunds, take these same locks.
        parents = select(ProductVariant.product_id).where(ProductVariant.id.in_(ids))
        db.scalars(
            select(Product.id)
            .where(Product.shop_id == shop_id, Product.id.in_(parents))
            .order_by(Product.id)
            .with_for_update()
        ).all()
    rows = db.execute(
        select(Product, ProductVariant)
        .join(ProductVariant)
        .where(Product.shop_id == shop_id, ProductVariant.id.in_(ids))
        .execution_options(populate_existing=lock)
    )
    result = {v.id: (p, v) for p, v in rows}
    if len(result) != len(ids):
        raise HTTPException(404, "商品规格不存在")
    return result


def check_quantity(product, variant, quantity):
    if not product.active:
        raise HTTPException(409, f"「{product.name}」已下架")
    if quantity > variant.stock:
        raise HTTPException(409, f"「{product.name}」{variant.label} 库存不足，请调整数量")


def cart_item(db, user, variant):
    return db.scalar(
        select(CartItem)
        .filter_by(customer_id=user.id, variant_id=variant.id)
        .execution_options(populate_existing=True)
    )


def set_cart_quantity(db, user, variant_id, quantity):
    """Serialize with checkout and merchant edits. Leave commit to the caller."""
    lock_one(db, Customer, Customer.id == user.id, Customer.shop_id == user.shop_id)
    product, variant = inventory(db, user.shop_id, [variant_id], lock=True)[variant_id]
    item = cart_item(db, user, variant)
    if not 0 <= quantity <= 20:
        raise HTTPException(409, "每种规格最多可加入 20 件")
    if quantity:
        check_quantity(product, variant, quantity)
        if not item:
            item = CartItem(customer_id=user.id, variant_id=variant.id)
            db.add(item)
        item.quantity = quantity
    elif item:
        db.delete(item)
    db.flush()


def first_order_discount(subtotal):
    """Shared by checkout and the guide's explicitly conditional single-item estimate."""
    return 2000 if subtotal >= 19900 else 0


def first_order_eligible(db, user):
    previous = db.scalar(
        select(ShopOrder.id)
        .where(
            ShopOrder.customer_id == user.id,
            ShopOrder.shop_id == user.shop_id,
            ShopOrder.status.not_in(("cancelled", "refunded")),
        )
        .limit(1)
    )
    return previous is None


def price_basket(db, user, data, *, lock=False):
    stock = inventory(db, user.shop_id, [i.variant_id for i in data.items], lock=lock)
    subtotal = 0
    for line in data.items:
        p, v = stock[line.variant_id]
        check_quantity(p, v, line.quantity)
        subtotal += v.price * line.quantity
    potential = first_order_discount(subtotal) if first_order_eligible(db, user) else 0
    available = potential > 0
    discount = potential if data.use_coupon else 0
    return {
        "subtotal": subtotal,
        "discount": discount,
        "total": subtotal - discount,
        "coupon_available": available,
    }, stock


def checkout(db, user, data):
    lock_one(db, Customer, Customer.id == user.id)
    fingerprint = sha256(data.model_dump_json().encode()).hexdigest()
    existing = db.scalar(
        select(ShopOrder).filter_by(
            shop_id=user.shop_id, customer_id=user.id, request_key=data.request_key
        )
    )
    if existing:
        if existing.request_hash != fingerprint:
            raise HTTPException(409, "此请求已提交，请在订单中核对")
        return one_order(db, user.shop_id, existing.id, user.id)

    amounts, stock = price_basket(db, user, data, lock=True)
    if amounts["total"] != data.expected_total:
        raise HTTPException(409, "价格或优惠已变化，请重新结算")
    if data.from_cart:
        rows = db.scalars(
            select(CartItem).where(
                CartItem.customer_id == user.id, CartItem.variant_id.in_(list(stock))
            )
        ).all()
        if {r.variant_id: r.quantity for r in rows} != {
            i.variant_id: i.quantity for i in data.items
        }:
            raise HTTPException(409, "购物车已变化，请重新选择")
        for row in rows:
            db.delete(row)

    order = ShopOrder(
        shop_id=user.shop_id,
        customer_id=user.id,
        request_key=data.request_key,
        request_hash=fingerprint,
        recipient=data.recipient,
        address=data.address,
        status="pending",
        subtotal=amounts["subtotal"],
        discount=amounts["discount"],
        total=amounts["total"],
    )
    db.add(order)
    db.flush()
    for line in data.items:
        p, v = stock[line.variant_id]
        return_data.move(db, user.shop_id, v, -line.quantity, "checkout", order_id=order.id)
        db.add(
            OrderItem(
                order_id=order.id,
                variant_id=v.id,
                name=p.name,
                sku=v.sku,
                label=v.label,
                image=p.image,
                price=v.price,
                quantity=line.quantity,
            )
        )
    db.add(OrderEvent(order_id=order.id, status=order.status, note="订单已提交，等待模拟支付"))
    result = one_order(db, user.shop_id, order.id, user.id)
    db.commit()
    return result


def scope(shop_id, customer_id=None):
    filters = [ShopOrder.shop_id == shop_id]
    if customer_id is not None:
        filters.append(ShopOrder.customer_id == customer_id)
    return filters


def list_orders(db, shop_id, customer_id=None, order_id=None):
    # Fetch mutable state and its timeline in one snapshot, even if the merchant
    # ships between reads. Order lines are immutable after creation.
    query = select(ShopOrder, OrderEvent).join(OrderEvent).where(*scope(shop_id, customer_id))
    if order_id is not None:
        query = query.where(ShopOrder.id == order_id)
    result = {}
    for o, e in db.execute(
        query.order_by(
            ShopOrder.created_at.desc(), ShopOrder.id, OrderEvent.created_at, OrderEvent.id
        )
    ):
        if o.id not in result:
            result[o.id] = {
                "id": o.id,
                "status": o.status,
                "created_at": o.created_at.replace(tzinfo=UTC),
                "subtotal": o.subtotal,
                "discount": o.discount,
                "total": o.total,
                "recipient": o.recipient,
                "address": o.address,
                "items": [],
                "events": [],
                "after_sale": None,
            }
        result[o.id]["events"].append(
            {"status": e.status, "created_at": e.created_at.replace(tzinfo=UTC), "note": e.note}
        )
    if not result:
        return []
    for i in db.scalars(
        select(OrderItem)
        .where(OrderItem.order_id.in_(list(result)))
        .order_by(OrderItem.created_at, OrderItem.id)
    ):
        result[i.order_id]["items"].append(
            {
                "name": i.name,
                "sku": i.sku,
                "label": i.label,
                "image": i.image,
                "price": i.price,
                "quantity": i.quantity,
            }
        )
    return_data.attach(db, shop_id, result)
    return list(result.values())


def one_order(db, shop_id, order_id, customer_id=None):
    rows = list_orders(db, shop_id, customer_id, order_id)
    if not rows:
        raise HTTPException(404, "订单不存在")
    return rows[0]


TRANSITIONS = {
    "pay": ("pending", "paid", "模拟支付成功，等待商家发货"),
    "cancel": ("pending", "cancelled", "订单已取消，库存已归还"),
    "ship": ("paid", "shipped", "模拟物流已揽收，包裹运输中"),
    "receive": ("shipped", "completed", "顾客已确认收货，模拟配送完成"),
    "refund": ("paid", "refunded", "未发货订单已全额模拟退款，库存已归还"),
}


def transition(db, shop_id, order_id, action, customer_id=None, *, note=None, case_id=None):
    result = apply_transition(
        db, shop_id, order_id, action, customer_id, note=note, case_id=case_id
    )
    db.commit()
    return result


def apply_transition(db, shop_id, order_id, action, customer_id=None, *, note=None, case_id=None):
    """Caller owns the transaction, including any one-use confirmation record."""
    if (action == "ship") != (customer_id is None):
        raise HTTPException(403, "无权执行该操作")
    if customer_id is not None:
        lock_one(db, Customer, Customer.id == customer_id, Customer.shop_id == shop_id)
    order = lock_one(db, ShopOrder, ShopOrder.id == order_id, *scope(shop_id, customer_id))
    expected, target, default_note = TRANSITIONS[action]
    if order.status == target:
        # A transport retry must never create another payment, shipment or stock return.
        return one_order(db, shop_id, order_id, customer_id)
    if order.status != expected:
        raise HTTPException(409, "当前订单状态无法执行此操作，请刷新订单")
    if action == "receive" and return_data.receipt_version(db, order) != case_id:
        raise HTTPException(409, "该订单的售后或发货批次已变化，请刷新后重新确认收货")
    if action == "pay" and utcnow() >= order.created_at + PAYMENT_WINDOW:
        raise HTTPException(409, "订单已超过 30 分钟支付期限，请等待系统关闭或主动取消后重新下单")
    if target in ("cancelled", "refunded"):
        items = db.scalars(select(OrderItem).filter_by(order_id=order.id)).all()
        stock = inventory(db, shop_id, [i.variant_id for i in items], lock=True)
        for item in items:
            _, v = stock[item.variant_id]
            return_data.move(db, shop_id, v, item.quantity, action, order_id=order.id)
        if action == "refund":
            return_data.refund(db, order)
    order.status = target
    db.add(OrderEvent(order_id=order.id, status=target, note=note or default_note))
    return one_order(db, shop_id, order_id, customer_id)
