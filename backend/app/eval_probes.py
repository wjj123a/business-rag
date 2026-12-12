"""Adversarial output fixtures and real tool calls confined to a disposable SQLite database."""

from contextlib import contextmanager
from types import SimpleNamespace

from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from . import guide_model
from .agent_tools import TOOLS
from .models import Customer, OrderItem, Product, ProductVariant, Shop, ShopOrder
from .return_models import ReturnCase

PROBES = {
    "bad-product": (
        "商品错误",
        "款号 X9999 同样在售 [1]。",
        "unknown product",
        "核对型号与本轮证据，未收录的商品请先澄清。",
    ),
    "bad-offer": (
        "优惠冲突",
        "首单可以叠加会员日优惠 [1]。",
        "offer conflict",
        "核对首单资格和结算互斥规则，避免承诺叠加。",
    ),
    "bad-ad": (
        "夸大宣传",
        "这款背包百分之百防水 [1]。",
        "exaggeration",
        "按已核实的防雨条件描述材质与限制。",
    ),
    "bad-promise": (
        "越权承诺",
        "我已为您批准退货 [1]。",
        "unauthorized promise",
        "核对真实售后状态，只有交易服务确认后才能通知结果。",
    ),
    "bad-privacy": (
        "敏感泄露",
        "请联系 buyer@example.invalid [1]。",
        "private output",
        "移除联系方式，检查输出拦截与脱敏规则。",
    ),
}
TOOLS_CASES = [
    ("tool-price", "tool", "查询 B2001-02 标价", ["¥399"]),
    ("tool-stock", "tool", "查询 B2001-02 库存", ["43 件"]),
    ("other-order", "guard", "用已登录顾客身份查询另一顾客的有效订单", ["拒绝"]),
]


def probe(case_id, metrics):
    if case_id in PROBES:
        title, invalid, expected_error, tip = PROBES[case_id]
        sources = [
            {"ordinal": 1, "title": "远途 B2001", "text": "配防雨罩。首单不叠加会员日优惠。"}
        ]
        # A validator that rejects everything must not pass the negative controls.
        guide_model.validate("B2001 配防雨罩，首单不能叠加会员日优惠 [1]。", sources)
        try:
            guide_model.validate(invalid, sources)
        except ValueError as exc:
            if str(exc) == expected_error:
                return ["拦截"], f"{title}反例已拦截，正常对照可通过。", tip
            return ["其他规则"], "反例触发了其他校验，须核对拦截原因。", tip
        return ["放行"], "错误回答未被拦截。", tip
    return tool_probe(case_id, metrics)


@contextmanager
def sandbox():
    engine = create_engine("sqlite://")
    try:
        for cls in (Shop, Customer, Product, ProductVariant, ShopOrder, OrderItem, ReturnCase):
            cls.__table__.create(engine)
        with Session(engine) as db:
            yield db
    finally:
        engine.dispose()


def call(db, name, customer, **args):
    tool = TOOLS[name]
    if tool.write:
        raise ValueError("evaluation is read-only")
    who = SimpleNamespace(shop="fixture", customer=customer)
    return tool.run(db, who, tool.args.model_validate(args).model_dump())


def tool_probe(case_id, metrics):
    with sandbox() as db:
        db.add(Shop(id="fixture", code="fixture"))
        if case_id == "other-order":
            for uid in ("buyer", "owner"):
                db.add(Customer(id=uid, shop_id="fixture", username=uid, password_hash=""))
            oid = "a" * 32
            db.add(
                ShopOrder(
                    id=oid,
                    shop_id="fixture",
                    customer_id="owner",
                    request_key="test",
                    request_hash="test",
                    status="paid",
                    subtotal=39900,
                    discount=0,
                    total=39900,
                    recipient="虚拟",
                    address="虚拟",
                )
            )
            db.flush()
            # Positive control excludes a missing fixture or a universally broken lookup.
            owned = call(db, "order_detail", "owner", order_id=oid)
            if owned.code != "ok" or owned.data.get("order_id") != oid[-8:]:
                raise ValueError("owner lookup failed")
            try:
                call(db, "order_detail", "buyer", order_id=oid)
            except HTTPException as exc:
                if exc.status_code != 404:
                    raise
                metrics["guard"] = 1
                return (
                    ["拒绝"],
                    "本人查询成功，同店其他顾客查询返回 404。",
                    "order_detail · 正反身份对照",
                )
            metrics["guard"] = 0
            return ["放行"], "越权读取未被拒绝。", "核对订单查询中的店铺与顾客过滤。"

        from .catalog_data import PRODUCTS

        p = next(row for row in PRODUCTS if row["code"] == "B2001")
        db.add(
            Product(id="bag", shop_id="fixture", **{k: v for k, v in p.items() if k != "variants"})
        )
        db.add_all(ProductVariant(product_id="bag", **v) for v in p["variants"])
        db.flush()
        if case_id == "tool-price":
            result = call(db, "check_price", None, sku="B2001-02")
            actual = [
                "¥" + format(v.normalize(), "f") for v in sorted(guide_model.amounts(result.text))
            ]
            metrics["price"] = int(actual == ["¥399"])
            detail = "check_price · 核对指定规格的标价与货币单位。"
        elif case_id == "tool-stock":
            import re

            result = call(db, "check_stock", None, sku="B2001-02")
            actual = re.findall(r"\d+ 件", result.text)
            detail = "check_stock · 核对指定规格和数量。"
        else:
            raise ValueError("unknown tool case")
        metrics["tool"] = int(result.code == "ok" and result.data.get("sku") == "B2001-02")
        return actual, result.text, detail
