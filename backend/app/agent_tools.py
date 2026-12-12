"""Declarative storefront tool registry. Writes return a preview, never a mutation."""

from functools import partial

from pydantic import Field

from . import agent_catalog as catalog
from . import agent_trade as trade
from .agent_protocol import Result, Tool
from .shop_orders import Input

execute = trade.execute


class Empty(Input):
    pass


class Search(Input):
    query: str = Field(min_length=1, max_length=500)


class PurchaseHistory(Input):
    query: str = Field(
        "", max_length=500, description="款号、颜色、品类或顾客比价原句，留空指上次购买"
    )


class ProductRef(Input):
    sku: str = Field(
        min_length=1,
        max_length=160,
        description="完整 SKU（如 B2001-02）或款号和规格，勿猜测颜色尺码",
    )


class Quantity(ProductRef):
    quantity: int = Field(1, ge=1, le=20)


class OrderRef(Input):
    order_id: str = Field(
        "",
        max_length=32,
        description="本人订单全号或至少六位尾号。查询默认最近一单。操作未指定时必须只有一个符合条件的订单",
    )


TOOLS = {
    "search_products": Tool(
        "按商品名、分类、颜色或款号查在售规格", Search, catalog.search_products, login=False
    ),
    "product_detail": Tool("商品说明与规格编号", ProductRef, catalog.product_detail, login=False),
    "check_price": Tool("查询实时标价", ProductRef, catalog.check_price, login=False),
    "check_stock": Tool("查询各规格实时库存", ProductRef, catalog.check_stock, login=False),
    "promotion_rules": Tool(
        "公开首单规则", Empty, lambda db, who, args: Result(trade.PROMOTION), login=False
    ),
    "coupon_eligibility": Tool("查询本人首单资格", Empty, trade.coupon_eligibility),
    "quote_item": Tool("按本人资格估算指定规格与数量的优惠和应付", Quantity, trade.quote_item),
    "view_cart": Tool("查看本人购物车、数量和标价", Empty, trade.view_cart),
    "quote_cart": Tool("估算本人整车优惠与应付总额", Empty, trade.quote_cart),
    "list_orders": Tool("本人最近五笔订单及状态", Empty, trade.list_orders),
    "order_detail": Tool("查询本人单笔订单状态、商品与金额", OrderRef, trade.order_detail),
    "track_order": Tool("本人模拟物流时间线", OrderRef, trade.track_order),
    "refund_eligibility": Tool("查询本人订单是否可退款及金额", OrderRef, trade.refund_eligibility),
    "compare_purchase": Tool(
        "上次购买的同规格实付与当前价格、库存比较", PurchaseHistory, trade.compare_purchase
    ),
    "add_to_cart": Tool(
        "预览增加购物车数量，需顾客确认。不得猜测规格", Quantity, trade.add_to_cart, write=True
    ),
}
for name, description in (
    ("cancel_order", "预览取消整笔待付款订单"),
    ("refund_order", "预览整笔未发货已付款订单的模拟退款"),
    ("confirm_receipt", "预览确认整笔已发货订单收货"),
):
    TOOLS[name] = Tool(
        description + "，需顾客确认",
        OrderRef,
        partial(trade.request_transition, action=trade.ACTIONS[name]),
        write=True,
    )
