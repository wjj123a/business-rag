"""Only approved storefront data may enter retrieval, model prompts or customer history."""

import hashlib
import json
import re
from urllib.parse import quote

from fastapi import HTTPException
from sqlalchemy import and_, select

from . import commerce, guide_admin, guide_recall, knowledge_loop
from .models import DocumentChunk, ProductMedia, PublicExcerpt, Shop
from .shop_orders import first_order_discount
from .ticket_safety import sensitive


def inventory(db, shop_id):
    shop = db.get(Shop, shop_id)
    products = commerce.catalog(db, shop_id)
    allowed = guide_admin.valid_public_versions(db, shop_id)
    rows = db.execute(
        select(PublicExcerpt, DocumentChunk.id)
        .outerjoin(
            DocumentChunk,
            and_(
                DocumentChunk.id == PublicExcerpt.chunk_id,
                DocumentChunk.version_id == PublicExcerpt.version_id,
            ),
        )
        .where(PublicExcerpt.shop_id == shop_id, PublicExcerpt.active.is_(True))
        .order_by(PublicExcerpt.id)
    )
    grants = knowledge_loop.grants(db, shop_id)
    excerpts = {}
    for e, chunk in rows:
        if sensitive(e.title) or sensitive(e.text):
            continue
        if e.id in grants and grants[e.id][0] != "published":
            continue
        if e.product_id and e.product_id not in products:
            continue
        if (e.version_id or e.chunk_id) and (not chunk or e.version_id not in allowed):
            continue
        excerpts[e.id] = {"id": e.id, "title": e.title, "text": e.text, "product_id": e.product_id}
    media = {}
    duplicates = {}
    for m in db.scalars(
        select(ProductMedia)
        .where(ProductMedia.shop_id == shop_id, ProductMedia.active.is_(True))
        .order_by(ProductMedia.id)
    ):
        if m.product_id not in products or sensitive(m.caption):
            continue
        try:
            guide_admin.media_path(m)
        except HTTPException:
            continue
        media[m.id] = {
            "id": m.id,
            "product_id": m.product_id,
            "kind": m.kind,
            "caption": m.caption,
            "url": f"/api/store/{quote(shop.code, safe='')}/media/{m.id}",
        }
        duplicates[m.id] = m.object_key
    return {
        "products": products,
        "excerpts": excerpts,
        "media": media,
        "keys": duplicates,
        "grants": grants,
    }


def money(fen):
    return "¥" + f"{fen / 100:.2f}".rstrip("0").rstrip(".")


def variants(p, refs):
    selected = [v for v in p["variants"] if v["id"] in refs.get("variant_ids", [])]
    rows = selected or p["variants"]
    ceiling = refs.get("max_price")
    return [v for v in rows if ceiling is None or (v["price"] <= ceiling and v["stock"] > 0)]


def product_text(p, refs):
    options = []
    for v in variants(p, refs):
        price = v["price"]
        state = "有货" if v["stock"] else "暂时售罄"
        line = f"{v['label']}（{v['sku']}）{money(price)}，{state}"
        discount = first_order_discount(price)
        if refs.get("offer") and discount and v["stock"]:
            line += f"，若符合首单且勾选优惠，单件预计 {money(price - discount)}"
        options.append(line)
    return p["description"] + "\n" + "。".join(options) + "。"


def comparison(products, refs):
    if not refs.get("compare") or len(products) < 2:
        return None
    columns = ["选购项"]
    prices_by_product, labels, capacities, weights = [], [], [], []
    for p in products:
        vs = variants(p, refs)
        available = [v for v in vs if v["stock"]]
        prices = sorted({v["price"] for v in available or vs})
        price = "–".join(money(n) for n in dict.fromkeys([prices[0], prices[-1]]))
        columns.append(p["name"])
        prices_by_product.append(price)
        labels.append("、".join(v["label"] for v in available) or "暂时售罄")
        size = re.search(r"(\d+(?:\.\d+)?)\s*(?:L\b|升)", p["name"], re.IGNORECASE)
        weight = re.search(
            r"净重\s*(\d+(?:\.\d+)?\s*(?:千克|克|kg|g))", p["description"], re.IGNORECASE
        )
        capacities.append(size[1] + " 升" if size else "未标注")
        weights.append(weight[1] if weight else "未标注")
    rows = [["标价", *prices_by_product], ["在售规格", *labels]]
    for title, values in [("容量", capacities), ("净重", weights)]:
        if any(v != "未标注" for v in values):
            rows.append([title, *values])
    rows.append(["选购要点", *[p["description"] for p in products]])
    return {"columns": columns, "rows": rows}


def select_refs(question, pool, current, previous, *, retrieval_options=None):
    approved = knowledge_loop.exact(question, pool, current)
    if approved:
        pid = pool["excerpts"][approved]["product_id"]
        refs = {
            "intent": "reviewed",
            "products": [pid] if pid else [],
            "excerpts": [approved],
            "media": [],
        }
        view = materialize(pool, refs)
        refs["digest"] = fingerprint(view)
        return refs, view, {"reviewed_match": True}
    options = retrieval_options or {}
    k = options.get("k")
    result = guide_recall.retrieve(
        question,
        list(pool["products"].values()),
        list(pool["excerpts"].values()),
        current_id=current,
        previous_ids=previous,
        media=list(pool["media"].values()),
        **options,
    )
    refs = {k: result.get(k) for k in ("intent", "compare", "max_price")}
    refs["variant_ids"] = result.get("variant_ids", [])
    refs["offer"] = result["intent"] == "discount"
    refs["products"] = [
        i
        for i in result["product_ids"]
        if i in pool["products"] and variants(pool["products"][i], refs)
    ][: k or 3]
    refs["excerpts"] = [
        i
        for i in result["excerpt_ids"]
        if i in pool["excerpts"]
        and (
            not pool["excerpts"][i]["product_id"]
            or pool["excerpts"][i]["product_id"] in refs["products"]
        )
    ][: k or 4]
    refs["media"] = []
    keys = set()
    for i in result["media_ids"]:
        m = pool["media"].get(i)
        if not m or m["product_id"] not in refs["products"] or pool["keys"][i] in keys:
            continue
        keys.add(pool["keys"][i])
        refs["media"].append(i)
    refs["media"].sort(key=lambda i: pool["media"][i]["kind"] == "video")
    view = materialize(pool, refs)
    # A product match alone cannot substantiate a specific service or customization.
    if knowledge_loop.missing_topic(question, view):
        refs.update(
            intent="unknown", products=[], excerpts=[], media=[], offer=False, compare=False
        )
        view = materialize(pool, refs)
    refs["digest"] = fingerprint(view)
    return refs, view, result.get("metrics", {})


def materialize(pool, refs):
    """Reconstruct the exact evidence scope, never trusting stale serialized product cards."""
    products = [pool["products"][i] for i in refs.get("products", [])]
    excerpts = [pool["excerpts"][i] for i in refs.get("excerpts", [])]
    media = [pool["media"][i] for i in refs.get("media", [])]
    sources = []

    def add(title, text):
        sources.append({"ordinal": len(sources) + 1, "title": title, "text": text})

    # Keep source numbering stable for the same set; product card order stays relevance-based.
    for p in sorted(products, key=lambda p: p["code"]):
        add(p["name"] + " · " + p["code"], product_text(p, refs))
    for e in sorted(excerpts, key=lambda e: (e["title"], e["id"])):
        add(e["title"], e["text"])
    if refs.get("offer"):
        add(
            "商城结算规则",
            "首笔有效订单满 199 元，勾选首单优惠可减 20 元，全场免运费。取消或全额退款不占用首单资格。优惠不叠加，是否符合条件及最终金额以结算页为准。",
        )
    for m in media:
        add("商品讲解视频" if m["kind"] == "video" else "商品图片", m["caption"])
    cards = [dict(p, variants=variants(p, refs)) for p in products]
    return {
        "sources": sources,
        "products": cards,
        "media": media,
        "comparison": comparison(products, refs),
    }


def fingerprint(view):
    # Source text includes current price and availability, not fluctuating unit counts.
    return hashlib.sha256(
        json.dumps([view["sources"], view["media"]], sort_keys=True).encode()
    ).hexdigest()


def restore(pool, refs):
    try:
        view = materialize(pool, refs)
        if fingerprint(view) == refs.get("digest"):
            return view
    except (KeyError, IndexError):
        pass
    return None


def direct(view):
    if not view["sources"]:
        return "我没有找到足够的本店公开资料。可以告诉我商品名称、货号、预算或使用场景。订单进度请在「我的订单」查看。"
    if view["products"]:
        lines = []
        for p in view["products"]:
            s = next(x for x in view["sources"] if x["title"] == p["name"] + " · " + p["code"])
            lines.append(f"{p['name']}：{s['text']} [{s['ordinal']}]")
        product_titles = {p["name"] + " · " + p["code"] for p in view["products"]}
    else:
        lines = []
        product_titles = set()
    for s in view["sources"]:
        if s["title"] not in product_titles | {"商品图片", "商品讲解视频"}:
            lines.append(f"{s['text']} [{s['ordinal']}]")
    return "\n\n".join(lines)


def safe_question(text):
    # Do not send obvious personal identifiers or keys to inference and embedding providers.
    return not re.search(
        r"(?i)(?<!\d)1[3-9]\d{9}(?!\d)|\d{17}[\dX]|sk-[\w-]{12,}|[\w.+-]+@[\w.-]+\.\w+", text
    )
