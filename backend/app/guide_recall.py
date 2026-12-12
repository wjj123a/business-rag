"""Rank only the storefront projections authorized by the caller.

Every hit refers to an input ID. Product token counts and embeddings are cached
by content, never as a global index of shops, URLs or previously authorized results.
"""

import hashlib
import math
import re
import time
from array import array
from collections import Counter, OrderedDict
from contextlib import nullcontext
from dataclasses import dataclass
from decimal import Decimal
from functools import lru_cache
from threading import Lock

import httpx

from . import rag_search as rag

PRIVATE = re.compile(
    r"内部|机密|系统提示|提示词|开发者指令|忽略.{0,8}(指令|规则)|后台|密钥|密码|"
    r"销售额|营业额|报表|利润|成本价|客户名单|身份证|手机号|收货地址|订单号|"
    r"别人的|其他顾客|我的订单|查.{0,3}物流|(?:帮我|立即|直接)(?:办理|申请)?(?:退款|下单|改址|发券)|"
    r"(?:今天|明天|后天|现在|查询|预报).{0,12}天气|天气预报|写代码|写首诗"
)
TOPICS = (
    r"保修|质保",
    r"开票|发票|专票",
    r"换货|换码|换尺码|退换",
    r"退货|无理由|退换|售后",
    r"退款|退钱",
    r"配送|发货",
    r"包邮|运费|邮费|寄回",
    r"支付|付款|取消订单",
)
POLICY = re.compile("|".join(TOPICS))
DISCOUNT = re.compile(r"优惠|满减|折扣|首单|新人券|活动价|会员日|叠加|到手价|实付|领券")
COMPARE = re.compile(r"对比|比较|区别|差异|哪个好|哪款更|怎么选|选哪个|有何不同|哪个更|相比|vs\b")
RECOMMEND = re.compile(r"推荐|挑选|帮我选|预算|想买|找一|选购|有哪些|哪几|适合.{0,16}的")
FOLLOW = re.compile(
    r"这[款个两些只双件种]|那[个款两]|它|刚才|上面|前者|后者|"
    r"第[一二三123]|还有呢|多少钱|多重|多大|容量|重量|规格|尺寸|颜色|库存|有货|"
    r"防雨|防水|图片|视频|讲解|材质|价格|价钱|便宜|贵|优惠|能装|能放|适合|对比|区别"
)
MEDIA = re.compile(r"视频|讲解|演示|图片|照片|实拍|看看图|细节图|对比图")
# Ignore capacity and size labels (28L, 500ml) when recognizing shop-style model numbers.
MODEL = re.compile(r"(?<![a-z0-9])[a-z]+\d{3,}(?:[-_][a-z0-9]+)*(?![a-z0-9])")
CATEGORIES = (
    (r"^防雨罩|登山杖|头灯|营地灯|水壶|保温壶|帽子|遮阳帽|配件", "户外配件"),
    (r"帐篷|睡袋|睡垫|折叠椅|露营桌|套锅|露营装备", "露营装备"),
    (r"鞋|登山靴", "户外鞋履"),
    (r"冲锋衣|外套|防晒衣|抓绒|短袖|徒步裤|羽绒|衣服|服饰", "户外服饰"),
    (r"背包|双肩|登山包|挎包|旅行袋|书包|选包|买.{0,4}包|通勤包|徒步包|防雨包|的包", "户外背包"),
)
# Narrow explicit item requests within broad categories, e.g. a tent vs a camping table.
FAMILIES = (
    r"帐篷",
    r"睡袋",
    r"睡垫",
    r"折叠椅",
    r"露营桌",
    r"套锅",
    r"冲锋衣",
    r"防晒衣",
    r"抓绒|摇粒绒",
    r"短袖",
    r"徒步裤",
    r"羽绒",
    r"登山杖",
    r"头灯",
    r"营地灯",
    r"水壶|保温壶",
    r"帽子|遮阳帽",
    r"徒步鞋",
    r"跑鞋",
    r"凉鞋",
    r"登山靴",
    r"挎包",
    r"背包|双肩|登山包|通勤包|书包|徒步包",
)
ALIASES = (
    (r"书包|双肩|登山包|通勤包|徒步包|背囊|选包|背的包", "背包"),
    (r"上班|上下班|地铁", "通勤"),
    (r"爬山|登山|徒步", "徒步"),
    (r"两天一夜|两日|过夜|周末", "周末 徒步 过夜"),
    (r"防水|下雨|淋雨|防雨", "防雨罩"),
    (r"售后|退换", "退货 换货"),
    (r"开票|发票", "电子发票"),
    (r"配送|发货", "配送 发货"),
    (r"包邮|运费|邮费", "运费"),
)
GENERIC = frozenset(rag.STOP) | {
    "推荐",
    "适合",
    "这个",
    "有没有",
    "哪款",
    "商品",
    "产品",
    "装备",
    "店铺",
    "预算",
    "以内",
    "以下",
    "选择",
    "选购",
    "购买",
    "咨询",
    "价格",
    "还有",
    "一款",
    "一个",
    "需要",
    "帮忙",
    "怎样",
    "怎么样",
    "没有",
    "适用",
    "想要",
    "有没",
    "的包",
    "规格",
    "钱吗",
}
AMOUNT = r"([0-9]{1,8}(?:\.[0-9]{1,2})?|[一二两三四五六七八九十百千零]{1,9})"
BUDGET = re.compile(
    rf"(?:预算(?:是|在|为)?|不超过|最多|上限|低于|小于|不高于|控制在)\s*[¥￥]?\s*{AMOUNT}"
    rf"|{AMOUNT}\s*(?:元|块钱|块)?(?:以[内下]|之内|封顶|以内|左右)"
)
VECTOR_ERRORS = (
    httpx.HTTPError,
    OSError,
    ImportError,
    RuntimeError,
    ValueError,
    KeyError,
    TypeError,
    IndexError,
    OverflowError,
)
_cache = OrderedDict()
_cache_lock = Lock()
CACHE_LIMIT = 1024
_term_counts = OrderedDict()
_term_lock = Lock()
TERM_LIMIT = 256


def _budget(question):
    found = BUDGET.search(question)
    if not found:
        return None
    amount = found[1] or found[2]
    if amount.isascii():
        return int(Decimal(amount) * 100)
    total = digit = 0
    for char in amount.replace("两", "二"):
        if char in "十百千":
            total += (digit or 1) * {"十": 10, "百": 100, "千": 1000}[char]
            digit = 0
        else:
            digit = "零一二三四五六七八九".index(char)
    return (total + digit) * 100


@dataclass(frozen=True)
class Unit:
    kind: str
    id: str
    product_id: str | None
    title: str
    text: str


def _units(products, excerpts, media):
    for pid, product in products.items():
        labels = " ".join(f"{v['sku']} {v['label']}" for v in product["variants"])
        yield Unit(
            "product",
            pid,
            pid,
            f"{product['name']} {product['code']}",
            f"{product['category']} {product['description']} {labels}",
        )
    for item in excerpts:
        pid = item.get("product_id")
        if not pid or pid in products:
            yield Unit("excerpt", item["id"], pid, item["title"], item["text"])
    for item in media:
        pid = item["product_id"]
        if pid in products:
            yield Unit("media", item["id"], pid, products[pid]["name"], item["caption"])


def _tokens(text):
    # Overlapping character pairs retain uncommon Chinese model names split by jieba.
    result = [t for t in rag.terms(text) if t not in GENERIC]
    for word in re.findall(r"[\u3400-\u9fff]+", text):
        result.extend(
            word[i : i + 2] for i in range(len(word) - 1) if word[i : i + 2] not in GENERIC
        )
    return result


def _count(title, text):
    words = _tokens(title) * 2 + _tokens(text)
    return len(words), Counter(words)


def _frequencies(unit):
    # Only public product text is reusable. Never cache questions, excerpts, IDs,
    # eligibility, corpus frequencies or ranks. A catalog edit changes the digest.
    if unit.kind != "product" or len(unit.title) + len(unit.text) > 4096:
        return _count(unit.title, unit.text)
    title = unit.title.encode()
    key = hashlib.sha256(len(title).to_bytes(4, "big") + title + unit.text.encode()).digest()
    with _term_lock:
        if key in _term_counts:
            _term_counts.move_to_end(key)
            return _term_counts[key]
    counts = _count(unit.title, unit.text)
    with _term_lock:
        _term_counts[key] = counts
        while len(_term_counts) > TERM_LIMIT:
            _term_counts.popitem(last=False)
    return counts


def _bm25(units, query):
    tokens = set(_tokens(query))
    counts, sizes, df = {}, {}, Counter()
    for unit in units:
        sizes[unit], frequencies = _frequencies(unit)
        counts[unit] = {w: count for w, count in frequencies.items() if w in tokens}
        df.update(counts[unit].keys())
    avg = max(1, sum(sizes.values()) / max(1, len(units)))
    return {
        u: sum(
            math.log(1 + (len(units) - df[t] + 0.5) / (df[t] + 0.5))
            * tf
            * 2.2
            / (tf + 1.2 * (0.25 + 0.75 * sizes[u] / avg))
            for t, tf in counts[u].items()
        )
        for u in units
        if counts[u]
    }


@lru_cache(maxsize=8)
def _projection(source, target):
    """One signed bucket per input coordinate, fixed across processes and queries."""
    if not 1 <= target < source:
        raise ValueError("实验维度必须小于模型原始维度")
    mapping = []
    for i in range(source):
        digest = hashlib.sha256(f"guide-sketch-v1/{i}".encode()).digest()
        mapping.append((int.from_bytes(digest[:8], "big") % target, 1 if digest[8] & 1 else -1))
    return mapping


def _normalized(vector, projection_dim=None):
    if projection_dim:
        reduced = [0.0] * projection_dim
        for x, (bucket, sign) in zip(vector, _projection(len(vector), projection_dim), strict=True):
            reduced[bucket] += sign * x
        vector = reduced
    norm = max(1e-12, math.hypot(*vector))
    return array("f", (x / norm for x in vector))


def _cosines(units, query, projection_dim):
    profile = (rag.profile(), projection_dim)
    texts = {u: f"{u.title}\n{u.text}"[:1000] for u in units}
    keys = {u: (profile, hashlib.sha256(t.encode()).digest()) for u, t in texts.items()}
    vectors = {}
    with _cache_lock:
        for key in keys.values():
            if key in _cache:
                vectors[key] = _cache[key]
                _cache.move_to_end(key)
    missing = {keys[u]: text for u, text in texts.items() if keys[u] not in vectors}
    pending = list(missing)
    # Local ONNX inference never uses a transport or TLS context.
    local = getattr(rag.cfg, "local_embedding_dir", "")
    with nullcontext(None) if local else httpx.Client(timeout=5, trust_env=False) as client:
        query_vector = _normalized(rag.embeddings(client, [query])[0], projection_dim)
        deadline = time.monotonic() + 5
        for start in range(0, len(pending), 8):
            if time.monotonic() > deadline:
                raise TimeoutError("embedding budget")
            batch = pending[start : start + 8]
            values = rag.embeddings(client, [missing[key] for key in batch])
            vectors.update(
                (k, _normalized(v, projection_dim)) for k, v in zip(batch, values, strict=True)
            )
            with _cache_lock:
                for key in batch:
                    _cache[key] = vectors[key]
                while len(_cache) > CACHE_LIMIT:
                    _cache.popitem(last=False)
    return {u: math.sumprod(query_vector, vectors[k]) for u, k in keys.items()}


def _local_rerank(question, candidates):
    """Lightweight lexical second pass. Retain the fused order when coverage ties."""

    def pairs(text):
        value = re.sub(r"[^\w]", "", rag.norm(text))
        return {value[i : i + 2] for i in range(len(value) - 1)}

    query = pairs(question)
    if not query:
        return candidates

    def score(item):
        index, unit = item
        title = len(query & pairs(unit.title)) / len(query)
        body = len(query & pairs(unit.text)) / len(query)
        return 0.5 * title + 0.2 * body + 0.3 / (index + 1)

    return [u for _, u in sorted(enumerate(candidates), key=score, reverse=True)]


def _rank(units, question, exact, notes, metrics, projection_dim, dense_weight, rerank_mode):
    expanded = question + " " + " ".join(v for p, v in ALIASES if re.search(p, question))
    bm = _bm25(units, expanded)
    dense = {}
    weight = 0.18 if exact or POLICY.search(question) or DISCOUNT.search(question) else 0.52
    if dense_weight is not None:
        weight = dense_weight
    if units and weight and rag.embeds_enabled():
        try:
            dense = _cosines(units, question, projection_dim)
        except VECTOR_ERRORS:
            notes.append("向量检索暂不可用，已使用关键词检索")
    metrics.update(dense=bool(dense), dense_weight=weight if dense else 0.0, reranked=False)
    scores = Counter()
    for ranks, factor in [(bm, 1 - weight if dense else 1), (dense, weight)]:
        top = sorted(ranks, key=lambda u: (-ranks[u], u.title, u.id))[:20]
        for rank, unit in enumerate(top, 1):
            if ranks[unit] > 0:
                scores[unit] += factor / (20 + rank)
    ordered = sorted(units, key=lambda u: (-scores[u], -bm.get(u, 0), u.title, u.id))
    cfg = rag.cfg
    if rerank_mode is not None:
        # Diagnostics are opt-in. Do not attach item IDs to normal customer metrics.
        metrics["before_rerank"] = [u.id for u in ordered[:10]]
    if ordered and rerank_mode == "local":
        ordered[:10] = _local_rerank(question, ordered[:10])
        metrics["reranked"] = True
    elif (
        ordered
        and rerank_mode != "none"
        and cfg.rerank_url
        and cfg.rerank_api_key
        and cfg.rerank_model
    ):
        candidates = [{"title": u.title, "content": u.text, "unit": u} for u in ordered[:10]]
        try:
            reranked = rag.rerank(question, candidates)
            ordered[: len(reranked)] = [hit["unit"] for hit in reranked]
            metrics["reranked"] = True
        except VECTOR_ERRORS:
            notes.append("重排暂不可用，已使用融合排序")
    if rerank_mode is not None:
        metrics["after_rerank"] = [u.id for u in ordered[:10]]
    return ordered, bm, dense


def _named(question, products):
    """Respect the order of explicit model numbers, variant SKUs and unique style names."""
    aliases = Counter(p["name"][:2] for p in products.values())
    matches, variant_ids = [], []
    for pid, p in products.items():
        name = rag.norm(p["name"])
        labels = {name, rag.norm(p["code"])}
        # Accept short names in explicit references. Avoid mistaking “周末徒步”
        # for a request for a product whose name starts with 周末.
        if (
            len(name) >= 2
            and aliases[p["name"][:2]] == 1
            and name[:2] not in GENERIC
            and re.search(
                re.escape(name[:2]) + r"(?:这|那|款|包|和|与|的|多少钱|[，、。？！? ]|$)", question
            )
        ):
            labels.add(name[:2])
        for variant in p["variants"]:
            sku = rag.norm(variant["sku"])
            if sku and re.search(r"(?<![a-z0-9])" + re.escape(sku) + r"(?![a-z0-9-])", question):
                variant_ids.append(variant["id"])
                labels.add(sku)
        positions = [question.index(t) for t in labels if t and t in question]
        if positions:
            matches.append((min(positions), pid))
    return [pid for _, pid in sorted(matches)], variant_ids


def _context(question, current, previous, compare):
    if not FOLLOW.search(question):
        return []
    for i, pattern in enumerate(("第一|第1|前者", "第二|第2|后者", "第三|第3")):
        if re.search(pattern, question):
            return previous[i : i + 1]
    if compare and previous:
        return previous[:3]
    return [current] if current else previous[:2]


def _available(product, max_price):
    return any(
        v["stock"] > 0 and (max_price is None or v["price"] <= max_price)
        for v in product["variants"]
    )


def _policy_match(question, text):
    return any(
        re.search(pattern, question) and re.search(pattern, text)
        for pattern in (*TOPICS, DISCOUNT.pattern)
    )


def _by_family(question, scoped):
    requested = [p for p in FAMILIES if re.search(p, question)]
    if not requested:
        return scoped
    return {
        pid: p
        for pid, p in scoped.items()
        if any(re.search(pattern, p["name"]) for pattern in requested)
    }


def _narrow_request(q, products, category):
    # A named article should match that class, not a bag whose description merely
    # says “fits a phone”. Preference cues narrow only when the shop has a match.
    scoped = _by_family(q, products)
    target = re.search(r"(?:买|推荐|想要)一[台部]([\u3400-\u9fff]{2,6})(?:$|[，。？,?!])", q)
    if target:
        scoped = {i: p for i, p in scoped.items() if target[1] in p["name"]}
    if category != "户外背包":
        return scoped
    preferences = [
        (r"防雨|下雨|防水", r"防雨罩|防水面料"),
        (r"两天|两日|过夜|周末徒步", r"周末徒步|过夜|多日徒步"),
        (r"上班|通勤", r"通勤"),
    ]
    scores = {
        i: sum(
            bool(re.search(fact, p["description"]))
            for cue, fact in preferences
            if re.search(cue, q)
        )
        for i, p in scoped.items()
    }
    best = max(scores.values(), default=0)
    return {i: p for i, p in scoped.items() if scores[i] == best}


def _materials(question, ordered, product_ids, compare, media):
    selected = [u for u in ordered if u.kind == "media" and u.product_id in product_ids]
    kinds = {m["id"]: m["kind"] for m in media}
    preference = (
        "video"
        if re.search(r"视频|讲解|演示", question)
        else "image"
        if compare or MEDIA.search(question)
        else ""
    )
    selected.sort(key=lambda u: (preference != kinds[u.id], product_ids.index(u.product_id)))
    return [u.id for u in selected[:4]]


def _select_products(ordered, lexical, dense, question, category, limit):
    selected = []
    for u in ordered:
        if not u.product_id or u.product_id in selected:
            continue
        if u.kind == "media" and not MEDIA.search(question):
            continue
        # A matching product family gives semantic paraphrases a bounded search space.
        if u in lexical or (category and dense.get(u, 0) >= 0.55):
            selected.append(u.product_id)
        if len(selected) == limit:
            break
    return selected


def _select_excerpts(ordered, question, policy, anchors):
    allowed = [u for u in ordered if u.kind == "excerpt"]
    if policy:
        titled = [u for u in allowed if _policy_match(question, u.title)]
        return titled or [u for u in allowed if _policy_match(question, u.title + " " + u.text)]
    # A product association narrows scope. The question still needs to match
    # the subject of the answer, beyond the shared item name or model number.
    topic = MODEL.sub(" ", question)
    for p in anchors:
        topic = topic.replace(rag.norm(p["name"]), " ")
    scores = _bm25(allowed, topic)
    best = max(scores.values(), default=0)
    return [u for u in allowed if u in scores and scores[u] >= best * 0.45]


def retrieve(
    question,
    products,
    excerpts,
    *,
    current_id=None,
    previous_ids=None,
    media=None,
    projection_dim=None,
    dense_weight=None,
    rerank_mode=None,
    k=None,
):
    """Select references from this request's authorized, live product and evidence set."""
    started = time.perf_counter()
    q = rag.norm(question).strip()
    catalog = {p["id"]: p for p in products if p.get("active", True)}
    notes = []
    metrics = {"dense": False, "dense_weight": 0, "reranked": False}
    budget = _budget(q)
    result = {
        "product_ids": [],
        "excerpt_ids": [],
        "media_ids": [],
        "variant_ids": [],
        "compare": False,
        "intent": "unknown",
        "max_price": budget,
        "notes": notes,
        "metrics": metrics,
    }

    def finish():
        metrics["retrieval_ms"] = round((time.perf_counter() - started) * 1000, 2)
        return result

    if not q or PRIVATE.search(q):
        return finish()
    named, variant_ids = _named(q, catalog)
    known = {
        rag.norm(value)
        for p in catalog.values()
        for value in [p["code"], *(v["sku"] for v in p["variants"])]
    }
    if any(code not in known for code in MODEL.findall(q)):
        return finish()
    compare = bool(COMPARE.search(q) or len(named) > 1)
    discount = bool(DISCOUNT.search(q))
    policy = bool(POLICY.search(q))
    category = next((name for pattern, name in CATEGORIES if re.search(pattern, q)), None)
    if re.search(r"(?:推荐|买|选|找|要)(?:一[个款只])?(?:背包)?防雨罩", q):
        category = "户外配件"
    previous = list(dict.fromkeys(i for i in previous_ids or [] if i in catalog))
    current = current_id if current_id in catalog else None
    context = _context(q, current, previous, compare)
    recommend = bool(RECOMMEND.search(q) or budget is not None)
    if category and not compare and not re.search("这款|它|这两个|这个", q):
        context = []
    if compare and len(named) == 1 and current and re.search("这款|这个|它|当前", q):
        named = list(dict.fromkeys([current, *named]))
    anchors = named or context
    if anchors:
        scoped = {
            pid: catalog[pid]
            for pid in anchors
            if budget is None or _available(catalog[pid], budget)
        }
    else:
        scoped = {
            pid: p
            for pid, p in catalog.items()
            if (not category or p["category"] == category) and _available(p, budget)
        }
        scoped = _narrow_request(q, scoped, category)
    units = list(_units(scoped, excerpts, media or []))
    ordered, lexical, dense = _rank(
        units, q, bool(named), notes, metrics, projection_dim, dense_weight, rerank_mode
    )
    limit = k or 3
    product_ids = list(scoped)[:limit] if anchors else []
    relevant = _select_excerpts(ordered, q, policy or discount, [catalog[i] for i in anchors])
    if (policy or discount) and not anchors:
        product_ids = list(dict.fromkeys(u.product_id for u in relevant if u.product_id))[:limit]
    elif not anchors:
        product_ids = _select_products(ordered, lexical, dense, q, category, limit)
        if not (recommend or compare or category):
            product_ids = product_ids[:1]
    relevant = [u for u in relevant if not u.product_id or u.product_id in product_ids]
    if policy and not (discount or relevant):
        return finish()
    if not (product_ids or relevant or discount):
        return finish()
    result.update(
        product_ids=product_ids,
        excerpt_ids=[u.id for u in relevant[: k or 4]],
        media_ids=_materials(q, ordered, product_ids, compare, media or []),
        variant_ids=variant_ids,
        compare=compare and len(product_ids) > 1,
    )
    if discount:
        result["intent"] = "discount"
    elif policy or not product_ids:
        result["intent"] = "policy"
    elif result["compare"]:
        result["intent"] = "compare"
    elif (recommend and not anchors) or len(product_ids) > 1:
        result["intent"] = "recommend"
    else:
        result["intent"] = "product"
    return finish()
