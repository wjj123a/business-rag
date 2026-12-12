"""Business boundaries exercised without a planner, cloud calls, or a running shop."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app import agent_tools as tools
from app import agent_trade
from app import shop_orders as orders
from app.catalog_data import PRODUCTS
from app.db import Base
from app.models import CartItem, Customer, Product, ProductVariant, Shop, ShopOrder


@pytest.fixture
def db():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as conn:
        for shop in ("s", "other"):
            conn.add(Shop(id=shop, code=shop))
            for name in ("a", "b"):
                conn.add(
                    Customer(id=shop + name, shop_id=shop, username=name, password_hash="unused")
                )
            for listing in PRODUCTS:
                product = Product(
                    shop_id=shop, **{k: v for k, v in listing.items() if k != "variants"}
                )
                conn.add(product)
                conn.flush()
                for v in listing["variants"]:
                    conn.add(ProductVariant(product_id=product.id, **v))
        conn.commit()
        yield conn
    engine.dispose()


ME = SimpleNamespace(shop="s", customer="sa")
OTHER = SimpleNamespace(shop="other", customer="othera")
STRANGER = SimpleNamespace(shop="s", customer="sb")
GUEST = SimpleNamespace(shop="s", customer=None)


def call(db, name, who=ME, **params):
    tool = tools.TOOLS[name]
    return tool.run(db, who, tool.args.model_validate(params).model_dump())


def variant(db, sku="B2001-02"):
    return db.scalar(
        select(ProductVariant)
        .join(Product)
        .where(Product.shop_id == "s", ProductVariant.sku == sku)
    )


def buy(db, *skus, pay=True):
    user = db.get(Customer, ME.customer)
    items = [orders.Line(variant_id=variant(db, s).id, quantity=1) for s in skus]
    quote = orders.Quote(items=items, use_coupon=True)
    total = orders.price_basket(db, user, quote)[0]["total"]
    data = orders.Checkout(
        **quote.model_dump(),
        recipient="私有名字",
        address="私有地址",
        request_key=uuid4().hex,
        expected_total=total,
        from_cart=False,
    )
    oid = orders.checkout(db, user, data)["id"]
    if pay:
        orders.transition(db, ME.shop, oid, "pay", ME.customer)
    return oid


def test_catalog_and_quotes(db):
    assert len(tools.TOOLS) >= 15
    assert "B2001-02" in call(db, "search_products", GUEST, query="黑色背包").text
    assert "780 克" in call(db, "product_detail", GUEST, sku="远途").text
    assert "¥399" in call(db, "check_price", GUEST, sku="b2001 岩黑").text
    assert str(variant(db).stock) in call(db, "check_stock", GUEST, sku="B2001-02").text
    assert "首笔" in call(db, "promotion_rules", GUEST).text
    assert call(db, "coupon_eligibility").data["eligible"]
    assert call(db, "quote_item", sku="B2001-02", quantity=2).data["total"] == 77800
    with pytest.raises(ValidationError):
        call(db, "add_to_cart", sku="B2001-02", quantity=True)
    with pytest.raises(ValidationError):
        call(db, "order_detail", customer_id=ME.customer)
    for sku in ("B2001", "B2001 红色", "B2001-99", "B2001-02 苔绿", "B2001 18升 岩黑"):
        with pytest.raises(HTTPException):
            call(db, "add_to_cart", sku=sku)


def test_all_seed_variants_are_addressable(db):
    for listing in PRODUCTS:
        for item in listing["variants"]:
            sku = item["sku"]
            assert call(db, "check_stock", GUEST, sku=sku).data == {"sku": sku}
            assert call(
                db, "check_stock", GUEST, sku=listing["code"] + " " + item["label"]
            ).data == {"sku": sku}


def test_cart_preview_reprices_and_rolls_back_with_caller(db):
    preview = call(db, "add_to_cart", sku="远途 黑色", quantity=2).preview
    with pytest.raises(HTTPException):
        tools.execute(db, STRANGER, "add_to_cart", preview)
    assert not db.scalar(select(CartItem))
    v = variant(db)
    v.price += 1
    db.commit()
    with pytest.raises(HTTPException):
        tools.execute(db, ME, "add_to_cart", preview)
    preview = call(db, "add_to_cart", sku=v.sku, quantity=2).preview
    tools.execute(db, ME, "add_to_cart", preview)
    assert "× 2" in call(db, "view_cart").text
    assert call(db, "quote_cart").data["total"] == 77802
    db.rollback()
    assert not db.scalar(select(CartItem))
    tools.execute(db, ME, "add_to_cart", preview)
    db.commit()
    with pytest.raises(HTTPException):
        tools.execute(db, ME, "add_to_cart", preview)
    assert db.scalar(select(CartItem)).quantity == 2
    assert "空" in call(db, "view_cart", STRANGER).text
    another = call(db, "add_to_cart", sku=v.sku).preview
    v.stock = 2
    db.flush()
    with pytest.raises(HTTPException):
        tools.execute(db, ME, "add_to_cart", another)


def test_no_order_leak_or_cross_shop_action(db):
    oid = buy(db, "B2001-02")
    preview = call(db, "refund_order", order_id=oid[-8:]).preview
    for who in (GUEST, STRANGER, OTHER, SimpleNamespace(shop="other", customer="sa")):
        for tool in ("order_detail", "track_order", "refund_eligibility", "refund_order"):
            with pytest.raises(HTTPException):
                call(db, tool, who, order_id=oid)
        with pytest.raises(HTTPException):
            tools.execute(db, who, "refund_order", preview)
    for tool in (
        "order_detail",
        "track_order",
        "refund_eligibility",
        "list_orders",
        "compare_purchase",
    ):
        result = call(db, tool)
        assert oid[-8:] in result.text
        assert "私有" not in str(result)
        assert oid not in str(result)
    assert not call(db, "coupon_eligibility").data["eligible"]
    assert call(db, "refund_eligibility").data["eligible"]
    assert db.get(ShopOrder, oid).status == "paid"


def test_recheck_shipping_before_refund_and_confirm_receipt(db):
    oid = buy(db, "A1001-01")
    preview = call(db, "refund_order").preview
    orders.transition(db, ME.shop, oid, "ship")
    with pytest.raises(HTTPException):
        tools.execute(db, ME, "refund_order", preview)
    assert "已发货" in call(db, "track_order").text
    assert not call(db, "refund_eligibility").data["eligible"]
    receive = call(db, "confirm_receipt").preview
    tools.execute(db, ME, "confirm_receipt", receive)
    db.commit()
    assert db.get(ShopOrder, oid).status == "completed"


def test_refund_and_cancel_restore_once(db):
    v = variant(db)
    initial = v.stock
    oid = buy(db, v.sku)
    pending = buy(db, v.sku, pay=False)
    buy(db, v.sku, pay=False)
    with pytest.raises(HTTPException):
        call(db, "cancel_order")
    for tool, target in (("refund_order", oid), ("cancel_order", pending)):
        preview = call(db, tool, order_id=target).preview
        tools.execute(db, ME, tool, preview)
        db.rollback()
        assert variant(db).stock == initial - 3 + (tool == "cancel_order")
        tools.execute(db, ME, tool, preview)
        db.commit()
        with pytest.raises(HTTPException):
            tools.execute(db, ME, tool, preview)
    assert variant(db).stock == initial - 1


def test_compare_uses_paid_same_color_and_skips_refunded_pending(db):
    oid = buy(db, "B2001-02")
    buy(db, "A1001-01")
    refunded = buy(db, "A1001-02")
    orders.transition(db, ME.shop, refunded, "refund", ME.customer)
    buy(db, "A1001-02", pay=False)
    v = variant(db)
    v.price = 35000
    v.stock = 0
    db.flush()
    answer = call(db, "compare_purchase", query="上次买的黑色背包现在便宜吗")
    assert answer.data == {"sku": "B2001-02", "order_id": oid[-8:]}
    assert "实付 ¥379" in answer.text and "便宜 ¥29" in answer.text and "库存不足" in answer.text
    assert call(db, "compare_purchase", query="红色背包").code == "not_found"
    assert call(db, "compare_purchase", STRANGER, query="黑色背包").code == "not_found"
    db.get(Product, v.product_id).active = False
    assert "下架" in call(db, "compare_purchase", query="B2001-02").text
    assert call(db, "search_products", query="B2001").code == "not_found"


def test_apportion_order_discount_and_disambiguate(db):
    buy(db, "A1001-02", "B2001-02")
    assert call(db, "compare_purchase", query="黑色背包").code == "clarify"
    answer = call(db, "compare_purchase", query="B2001-02")
    assert "整单实付 ¥638" in answer.text
    assert "估算实付 ¥386.87" in answer.text
    items = [SimpleNamespace(id=i, price=100, quantity=1) for i in "abc"]
    assert agent_trade.apportioned(items, 200) == {"a": 67, "b": 67, "c": 66}
