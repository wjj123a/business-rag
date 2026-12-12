"""Customer-scoped shopping facts and reversible previews. The caller owns commit."""

import re
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import or_, select

from . import agent_catalog as catalog
from . import return_data
from . import shop_orders as orders
from .agent_protocol import Result
from .guide_evidence import money
from .models import CartItem, Customer, OrderEvent, OrderItem, Product, ProductVariant, ShopOrder

STATUS = {
    "pending": "待付款",
    "paid": "已付款待发货",
    "shipped": "已发货",
    "completed": "已收货",
    "cancelled": "已取消",
    "refunded": "已模拟退款",
}
ACTIONS = {"cancel_order": "cancel", "refund_order": "refund", "confirm_receipt": "receive"}
PROMOTION = "首笔有效订单满 ¥199，结算时勾选可减 ¥20。待付款订单也占用首单资格，取消或全额退款后该单不再占用。"


def customer(db, who, *, lock=False):
    if not who.customer:
        raise HTTPException(401, "请先登录本店顾客账号。")
    where = (Customer.id == who.customer, Customer.shop_id == who.shop)
    if lock:
        return orders.lock_one(db, Customer, *where)
    user = db.scalar(select(Customer).where(*where))
    if user is None:
        raise HTTPException(401, "请重新登录本店顾客账号。")
    return user


def coupon_eligibility(db, who, args):
    available = orders.first_order_eligible(db, customer(db, who))
    state = "你目前保有首单资格。" if available else "你已有有效订单，目前不符合首单条件。"
    return Result(state + PROMOTION, {"eligible": available})


def quote(db, user, items, title):
    if not items:
        return Result("购物车还是空的。")
    if len(items) > 30:
        return Result("一次最多结算 30 个规格，请到购物车分批选择。", code="clarify")
    data = orders.Quote(items=items, use_coupon=True)
    totals, _ = orders.price_basket(db, user, data)
    offer = "已按勾选首单优惠估算" if totals["coupon_available"] else "当前无可用首单优惠"
    text = (
        f"{title}商品合计 {money(totals['subtotal'])}，{offer}，减免 {money(totals['discount'])}，"
        f"预计应付 {money(totals['total'])}。以提交订单时的结算为准。"
    )
    return Result(text, totals)


def quote_item(db, who, args):
    user = customer(db, who)
    ((p, v),) = catalog.selection(db, who, args["sku"], one=True)
    qty = args.get("quantity", 1)
    result = quote(
        db, user, [orders.Line(variant_id=v.id, quantity=qty)], f"{catalog.brief(p, v)} × {qty}，"
    )
    result.data["sku"] = v.sku
    return result


def basket(db, user):
    return db.execute(
        select(CartItem, Product, ProductVariant)
        .join(ProductVariant, CartItem.variant_id == ProductVariant.id)
        .join(Product, ProductVariant.product_id == Product.id)
        .where(CartItem.customer_id == user.id, Product.shop_id == user.shop_id)
        .order_by(CartItem.created_at.desc())
        .limit(31)
    ).all()


def view_cart(db, who, args):
    rows = basket(db, customer(db, who))
    if not rows:
        return Result("购物车还是空的。")
    lines = []
    for item, p, v in rows[:10]:
        state = (
            "已下架"
            if not p.active
            else money(v.price) + ("，库存不足" if v.stock < item.quantity else "")
        )
        lines.append(f"{catalog.brief(p, v)} × {item.quantity}，{state}")
    if len(rows) > 10:
        lines.append("这里只列出最近 10 个规格，全部商品请到购物车查看。")
    return Result("\n".join(lines), catalog.targets([(p, v) for _, p, v in rows]))


def quote_cart(db, who, args):
    user = customer(db, who)
    items = [
        orders.Line(variant_id=v.id, quantity=item.quantity) for item, _, v in basket(db, user)
    ]
    return quote(db, user, items, "购物车内")


def cart_preview(db, user, p, v, qty):
    item = orders.cart_item(db, user, v)
    old = item.quantity if item else 0
    total = old + qty
    if qty < 1 or total > 20:
        raise HTTPException(409, "每种规格最多可加入 20 件，请核对购物车数量。")
    orders.check_quantity(p, v, total)
    text = (
        f"将 {catalog.brief(p, v)} 加入购物车 {qty} 件，单价 {money(v.price)}。"
        f"该规格由 {old} 件变为 {total} 件，优惠前小计 {money(v.price * total)}。本次不会下单或扣款。"
    )
    preview = {
        "customer_id": user.id,
        "variant_id": v.id,
        "quantity": qty,
        "old": old,
        "price": v.price,
        "text": text,
    }
    return Result(text, {"sku": v.sku}, preview)


def add_to_cart(db, who, args):
    user = customer(db, who)
    ((p, v),) = catalog.selection(db, who, args["sku"], one=True)
    return cart_preview(db, user, p, v, args.get("quantity", 1))


def owned(user):
    return (
        select(ShopOrder)
        .where(*orders.scope(user.shop_id, user.id))
        .order_by(ShopOrder.created_at.desc(), ShopOrder.id.desc())
    )


def short(order):
    return order.id[-8:]


def stamp(row):
    return (row.created_at + timedelta(hours=8)).strftime("%Y-%m-%d %H:%M")


def label(order):
    return f"尾号 {short(order)} · {stamp(order)} · {STATUS[order.status]}"


def lines(db, order):
    return db.scalars(
        select(OrderItem).where(OrderItem.order_id == order.id).order_by(OrderItem.id)
    ).all()


def summary(items):
    names = [f"{i.name} {i.label}（{i.sku}）× {i.quantity}" for i in items[:4]]
    if len(items) > 4:
        names.append(f"等共 {len(items)} 个规格，完整明细请看订单")
    return "、".join(names)


def resolve(db, user, value, action=None):
    query = owned(user)
    value = value.strip().removeprefix("#").lower()
    if value:
        if not re.fullmatch("[0-9a-f]{6,32}", value):
            raise HTTPException(422, "请填写订单全号或至少 6 位订单尾号。")
        query = query.where(or_(ShopOrder.id.startswith(value), ShopOrder.id.endswith(value)))
    elif action and action != "refund":
        # A request about a shipped order must never select an unrelated older paid order
        # just because that older order is eligible for an immediate refund.
        query = query.where(ShopOrder.status == orders.TRANSITIONS[action][0])
    found = db.scalars(query.limit(2)).all()
    if not found:
        raise HTTPException(404, "未找到符合条件的本人订单，请在「我的订单」核对单号和状态。")
    if len(found) > 1 and (action or value):
        raise HTTPException(409, "匹配到多笔订单，请在「我的订单」核对后指定完整单号。")
    return found[0]


def list_orders(db, who, args):
    rows = db.scalars(owned(customer(db, who)).limit(5)).all()
    if not rows:
        return Result("你在本店还没有订单。")
    text = "\n".join(f"{label(o)} · 订单金额 {money(o.total)}" for o in rows)
    return Result("最近的订单（北京时间）\n" + text, {"order_ids": [short(o) for o in rows]})


def order_detail(db, who, args):
    o = resolve(db, customer(db, who), args.get("order_id", ""))
    items = lines(db, o)
    text = f"{label(o)}\n{summary(items)}\n商品 {money(o.subtotal)}，优惠 {money(o.discount)}，订单金额 {money(o.total)}。"
    text += return_data.summary(return_data.latest(db, o))
    data = {"order_id": short(o), "status": o.status}
    if len(items) == 1:
        data["sku"] = items[0].sku
    else:
        data["skus"] = [i.sku for i in items[:4]]
    return Result(text, data)


def track_order(db, who, args):
    o = resolve(db, customer(db, who), args.get("order_id", ""))
    events = db.scalars(
        select(OrderEvent)
        .where(OrderEvent.order_id == o.id)
        .order_by(OrderEvent.created_at, OrderEvent.id)
    )
    # Service events retain the order status. Show shipment transitions once, and
    # obtain the service state from the scoped case instead of exposing free-text notes.
    transitions = []
    previous_status = None
    for event in events:
        if event.status != previous_status:
            transitions.append(f"{stamp(event)} {STATUS[event.status]}")
        previous_status = event.status
    case = return_data.latest(db, o)
    if case:
        transitions.append(return_data.summary(case))
    timeline = "\n".join(transitions)
    return Result(
        f"尾号 {short(o)} 的模拟进度（北京时间），没有真实运单。\n{timeline}",
        {"order_id": short(o), "status": o.status},
    )


def refund_eligibility(db, who, args):
    o = resolve(db, customer(db, who), args.get("order_id", ""))
    info = {
        "pending": "尚未付款，可取消订单。",
        "paid": f"尚未发货，可以申请整单模拟退款 {money(o.total)}。需另行确认。",
        "shipped": "已经发货，可到「我的订单」申请整单退货或同规格整单换新，由商家审核。",
        "completed": "已经收货，可到「我的订单」申请整单退货或同规格整单换新，由商家审核。",
        "cancelled": "订单已取消，无需退款。",
        "refunded": "已完成整单模拟退款。",
    }
    case = return_data.latest(db, o)
    text = return_data.summary(case)
    if not case or case.status not in return_data.ACTIVE:
        text += info[o.status]
    return Result(label(o) + "。" + text, {"order_id": short(o), "eligible": o.status == "paid"})


def order_preview(db, o, action):
    expected = orders.TRANSITIONS[action][0]
    if o.status != expected:
        if action == "refund" and o.status in ("shipped", "completed"):
            raise HTTPException(409, "该订单已发货，请在「我的订单」申请整单退货并跟进处理。")
        raise HTTPException(
            409, f"该订单{STATUS[o.status]}。此操作只适用于{STATUS[expected]}的订单。"
        )
    effect = {
        "cancel": "取消整笔待付款订单，释放库存。",
        "refund": f"对整笔订单模拟退款 {money(o.total)}，释放库存，不涉及真实资金。",
        "receive": "将整笔订单标为已收货。请核对模拟配送状态。",
    }[action]
    text = f"{effect}\n{label(o)} · 订单金额 {money(o.total)}\n{summary(lines(db, o))}"
    preview = {
        "order_id": o.id,
        "status": o.status,
        "total": o.total,
        "action": action,
        "text": text,
    }
    if action == "receive" and (version := return_data.receipt_version(db, o)):
        preview["shipment"] = version
    return Result(text, {"order_id": short(o)}, preview)


def request_transition(db, who, args, *, action):
    order = resolve(db, customer(db, who), args.get("order_id", ""), action)
    return order_preview(db, order, action)


def execute(db, who, name, preview):
    """Lock targets in the same order as normal checkout. Never re-resolve 'latest'."""
    user = customer(db, who, lock=True)
    changed = HTTPException(409, "商品、购物车或订单已变化，请重新发起并确认。")
    if name == "add_to_cart":
        vid = preview["variant_id"]
        p, v = orders.inventory(db, user.shop_id, [vid], lock=True)[vid]
        if cart_preview(db, user, p, v, preview["quantity"]).preview != preview:
            raise changed
        total = preview["old"] + preview["quantity"]
        orders.set_cart_quantity(db, user, vid, total)
        return f"已加入购物车。{catalog.brief(p, v)} 现有 {total} 件。"
    if name not in ACTIONS:
        raise HTTPException(403, "此操作不可执行。")
    action = ACTIONS[name]
    o = orders.lock_one(
        db, ShopOrder, ShopOrder.id == preview["order_id"], *orders.scope(user.shop_id, user.id)
    )
    if order_preview(db, o, action).preview != preview:
        raise changed
    orders.apply_transition(
        db, user.shop_id, o.id, action, user.id, case_id=preview.get("shipment")
    )
    if action == "refund":
        return f"尾号 {short(o)} 的订单已全额模拟退款 {money(o.total)}。"
    return f"尾号 {short(o)} 的订单{STATUS[o.status]}。"


def apportioned(items, total):
    """Allocate paid cents by largest remainder, using immutable IDs to break ties."""
    subtotal = sum(i.price * i.quantity for i in items)
    shares = {i.id: divmod(total * i.price * i.quantity, subtotal) for i in items}
    remaining = total - sum(q for q, _ in shares.values())
    extra = set(sorted(shares, key=lambda k: (-shares[k][1], k))[:remaining])
    return {k: q + int(k in extra) for k, (q, _) in shares.items()}


def compare_purchase(db, who, args):
    user = customer(db, who)
    query = args.get("query", "")
    eligible = owned(user).where(ShopOrder.status.in_(("paid", "shipped", "completed")))
    generic = re.fullmatch(
        r"(上次|上回|之前|最近|买过?|购买|的|那[个件款]|商品|现在|便宜|贵|价格|比价|我|吗|了|更|多少|[？?，,\s])*",
        query,
    )
    variants = None
    if not generic:
        variants = {v.id for _, v in catalog.candidates(db, who.shop, query, include_inactive=True)}
        if not variants:
            return Result("没有匹配该描述的购买记录，请提供款号和规格。", code="not_found")
        eligible = eligible.where(
            ShopOrder.id.in_(select(OrderItem.order_id).where(OrderItem.variant_id.in_(variants)))
        )
    o = db.scalar(eligible.limit(1))
    if not o:
        return Result("没有找到符合条件且未退款的已付款记录。", code="not_found")
    items = lines(db, o)
    matched = [i for i in items if variants is None or i.variant_id in variants]
    if len(matched) != 1:
        return Result(
            "最近一笔匹配订单有多个规格，请指定要比价的规格编号。\n" + summary(matched),
            {"skus": [i.sku for i in matched[:4]]},
            code="clarify",
        )
    item = matched[0]
    paid = apportioned(items, o.total)[item.id]
    data = {"order_id": short(o), "sku": item.sku}
    text = (
        f"{stamp(o)} 的订单尾号 {short(o)}，{item.name} {item.label}（{item.sku}）× {item.quantity}，"
        f"当时单价 {money(item.price)}，整单实付 {money(o.total)}。"
    )
    if len(items) > 1:
        text += f"按各项原价占比分摊，该规格估算实付 {money(paid)}。"
    p, v = orders.inventory(db, user.shop_id, [item.variant_id], lock=False)[item.variant_id]
    if not p.active or v.sku != item.sku or v.label != item.label:
        return Result(text + "原规格已下架或变更，无法同规格比价。", data)
    current = v.price * item.quantity
    delta = current - paid
    difference = (
        "持平" if not delta else ("贵 " + money(delta) if delta > 0 else "便宜 " + money(-delta))
    )
    text += f"现在同规格单价 {money(v.price)}，库存 {v.stock} 件。按当前标价买同样数量共 {money(current)}，与上次该规格实付相比{difference}。"
    if v.stock < item.quantity:
        text += "目前库存不足以买齐相同数量。"
    return Result(text, data)
