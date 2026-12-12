"""Resolve customer product references against this shop's catalog only."""

import re
from unicodedata import normalize

from fastapi import HTTPException
from sqlalchemy import select

from .agent_protocol import Result
from .guide_evidence import money
from .models import Product, ProductVariant

CODE = re.compile(r"(?<![A-Z0-9])[A-Z]\d{4}(?:-\d+)?(?![A-Z0-9-])")
SIZE = re.compile(r"(?<![A-Z0-9-])(?:XL|S|M|L|[34]\d|[1-9]\d*ML)(?![A-Z0-9-])")
COLORS = "黑白红橙黄绿蓝紫灰粉棕"
CAPACITY = re.compile(r"(?<![\d-])(\d{1,3})(?:L(?![A-Z])|升)")
CATEGORIES = {
    "背包": "户外背包",
    "书包": "户外背包",
    "衣服": "户外服饰",
    "鞋子": "户外鞋履",
    "露营装备": "露营装备",
    "配件": "户外配件",
}


def normalized(value):
    return normalize("NFKC", value).upper().replace("–", "-").strip()


def candidates(db, shop, query, *, include_inactive=False):
    q = normalized(query)
    stmt = select(Product, ProductVariant).join(ProductVariant).where(Product.shop_id == shop)
    if not include_inactive:
        stmt = stmt.where(Product.active)
    codes = set(CODE.findall(q))
    if codes:
        stmt = stmt.where(Product.code.in_(codes) | ProductVariant.sku.in_(codes))
    rows = db.execute(stmt.order_by(Product.code, ProductVariant.sku)).all()
    if not rows:
        return []
    rest = CODE.sub(" ", q)
    sizes = set(SIZE.findall(rest))
    capacities = set(CAPACITY.findall(rest))
    labels = {normalized(v.label) for _, v in rows if not SIZE.fullmatch(normalized(v.label))}
    labels = {label for label in labels if label in q and label != "黑色"}
    colors = {c for c in COLORS if c in q}
    if not codes:
        # Generic "背包" also occurs in the name of a rain cover in another category.
        category = next((cat for word, cat in CATEGORIES.items() if word in q), None)
        if category and "防雨罩" not in q:
            rows = [(p, v) for p, v in rows if p.category == category]
        names = {normalized(p.name) for p, _ in rows}
        hits = [name[:2] for name in names if name[:2] in q]
        if hits:
            rows = [(p, v) for p, v in rows if normalized(p.name)[:2] in hits]
        else:
            tokens = {q[i : i + 2] for i in range(len(q) - 1)}
            matched = [(p, v) for p, v in rows if any(t in normalized(p.name) for t in tokens)]
            if matched and not (category == "户外背包" and "背包" in q):
                rows = matched
            elif (
                not category
                and not (labels or sizes or capacities)
                and not (colors and re.search(r"那[一]?[件款个]|[黑白红橙黄绿蓝紫灰粉棕]色?包", q))
            ):
                return []
    if capacities:
        rows = [
            (p, v) for p, v in rows if capacities.intersection(CAPACITY.findall(normalized(p.name)))
        ]
    if sizes:
        rows = [(p, v) for p, v in rows if normalized(v.label) in sizes]
    if labels:
        rows = [(p, v) for p, v in rows if normalized(v.label) in labels]
    if colors:
        rows = [(p, v) for p, v in rows if any(c in v.label for c in colors)]
    return rows


def brief(p, v):
    return f"{p.name} · {v.label}（{v.sku}）"


def targets(rows):
    skus = [v.sku for _, v in rows[:10]]
    return {"sku": skus[0]} if len(rows) == 1 else {"skus": skus}


def selection(db, who, sku, *, one=False):
    if one and len(set(CODE.findall(normalized(sku)))) > 1:
        raise HTTPException(409, "请一次指定一个商品规格。")
    rows = candidates(db, who.shop, sku)
    if not rows:
        raise HTTPException(404, "没有找到匹配的在售商品，请核对款号、颜色或尺码。")
    if len(rows) > 1 and (one or len({p.id for p, _ in rows}) > 1):
        options = "、".join(brief(p, v) for p, v in rows[:8])
        raise HTTPException(409, f"请指定一个完整规格编号。可选 {options}。")
    return rows


def search_products(db, who, args):
    rows = candidates(db, who.shop, args["query"])
    if not rows:
        return Result("没有匹配的在售商品，请提供款号或名称。", code="not_found")
    lines = [
        f"{brief(p, v)} {money(v.price)}，{'有货' if v.stock else '售罄'}" for p, v in rows[:10]
    ]
    if len(rows) > 10:
        lines.append("以上仅展示前 10 个规格，请补充款号缩小范围。")
    return Result("\n".join(lines), targets(rows))


def product_detail(db, who, args):
    rows = selection(db, who, args["sku"])
    p = rows[0][0]
    options = "、".join(f"{v.label}（{v.sku}）" for _, v in rows[:10])
    return Result(f"{p.name} · {p.code}\n{p.description[:500]}\n规格 {options}", targets(rows))


def check_price(db, who, args):
    rows = selection(db, who, args["sku"])
    lines = [
        f"{brief(p, v)} 单价 {money(v.price)}{'（售罄）' if not v.stock else ''}"
        for p, v in rows[:10]
    ]
    return Result("\n".join(lines), targets(rows))


def check_stock(db, who, args):
    rows = selection(db, who, args["sku"])
    lines = [f"{brief(p, v)} 当前库存 {v.stock} 件" for p, v in rows[:10]]
    return Result("\n".join(lines), targets(rows))
