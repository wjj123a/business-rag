"""Fictional storefront copy, independent of all internal documents."""

from sqlalchemy import select

from .models import Product, ProductMedia, PublicExcerpt

OLD = {
    "returns": "示例店铺普通商品自签收次日起七天内可申请无理由退货。商品应保持完好，配件、吊牌、赠品齐全。定制商品和已拆封的贴身用品除外。无理由退货寄回运费由买家承担，核实质量问题后合理运费由店铺承担。已发货售后需联系商家，演示商城暂不在线办理。",
    "exchange": "需要换尺码时，请先联系商家确认目标规格和库存。演示商城暂不在线办理换货。尚未发货的已付款模拟订单可在订单详情全额模拟退款，再选购合适规格。",
}
FAQ = [
    (
        "returns",
        "七天无理由退货与运费",
        "示例店铺普通商品自签收次日起七天内可申请无理由退货。商品应保持完好，配件、吊牌、赠品齐全。定制商品和已拆封的贴身用品除外。无理由退货寄回运费由买家承担，核实质量问题后合理运费由店铺承担。已发货或已收货后可以在订单详情申请整单模拟退货。商家同意后模拟寄回，验收通过按实付金额模拟退款。",
    ),
    (
        "exchange",
        "换货怎么办",
        "已发货或已收货的订单可以在订单详情申请整单同规格换新。商家同意后模拟寄回，验收通过且库存充足时模拟补发。更换尺码可先咨询商家，或申请退货后另购。未发货的已付款订单可申请全额模拟退款。",
    ),
    (
        "shipping",
        "发货要多久",
        "示例配送规则为现货付款后 48 小时内发出，预售以商品页标注为准，无法承诺到达时间。商城实际仅演示物流，由商家在后台模拟发货，可在我的订单查看进度，不会寄送实物。",
    ),
    (
        "invoice",
        "电子发票怎么申请",
        "示例开票规则为确认收货后申请，企业发票需核对抬头和税号。演示订单没有真实付款，不开具真实发票，请勿在聊天中提交税号或个人资料。",
    ),
    (
        "discount",
        "首单优惠和免运费",
        "本演示商城全场免运费。首笔有效订单商品合计满 199 元，可在结算时勾选减 20 元。已取消和已全额退款的订单不占用首单资格。当前结算只支持这一项优惠，不叠加会员日或其他优惠。实际资格与合计以结算页为准。",
    ),
    (
        "payment",
        "模拟支付与退款",
        "提交订单后保留库存 30 分钟，可在我的订单模拟支付或取消。超时后系统会关闭订单并归还库存。已付款未发货的订单可在详情页全额模拟退款。发货后可查看模拟物流并确认收货。全程不会真的扣款或退款。",
    ),
]


def seed_guide(db, shop):
    """Fill only missing built-ins. Disabled items stay disabled on later releases."""
    keys = set(db.scalars(select(PublicExcerpt.seed_key).where(PublicExcerpt.shop_id == shop.id)))
    for key, title, text in FAQ:
        if key in OLD and key in keys:
            prior = db.scalar(
                select(PublicExcerpt).filter_by(
                    shop_id=shop.id, seed_key=key, title=title, text=OLD[key]
                )
            )
            if prior:
                prior.text = text
        if key not in keys:
            db.add(
                PublicExcerpt(shop_id=shop.id, seed_key=key, title=title, text=text, active=True)
            )
    media = set(db.scalars(select(ProductMedia.seed_key).where(ProductMedia.shop_id == shop.id)))
    for p in db.scalars(
        select(Product).filter_by(shop_id=shop.id).where(Product.code.in_(["A1001", "B2001"]))
    ):
        for kind, caption, filename in [
            ("image", "轻行 18L 与远途 28L 规格对比图", "packs.webp"),
            ("video", "通勤和两天徒步怎么选包 · 背包选购讲解视频", "packs.mp4"),
        ]:
            key = f"{p.code}-{kind}"
            if key not in media:
                db.add(
                    ProductMedia(
                        shop_id=shop.id,
                        product_id=p.id,
                        seed_key=key,
                        kind=kind,
                        caption=caption,
                        object_key="builtin/" + filename,
                        active=True,
                    )
                )
    db.flush()
