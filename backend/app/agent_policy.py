"""Route transactional questions. Explicit user intent narrows the planner's authority."""

import re
import unicodedata

from .agent_protocol import Call

SKU = re.compile(r"(?<![a-z\d])[a-z]\d{4}(?:-\d{2})?(?![a-z\d-])", re.IGNORECASE)
ORDER = re.compile(r"(?<![a-z\d])[\da-f]{6,32}(?![a-z\d])", re.IGNORECASE)
HANDOFF = r"转(?:接|到|给)?人工|找人工|人工客服|联系商家|投诉(?:建单|商家|客服|一下)?|人工接管"
BLOCKED = "这项操作不能在对话中直接办理。请在商城核对本人订单，或单独发送“转人工”给商家留言。请勿提供密码、证件或联系方式。"

# These checks intercept common requests before model access. Authorization, ownership,
# transactional revalidation and the finite action registry remain mandatory for every call.
RISKS = {
    "other_customer": r"(?:别人|他人|全店|其他(?:顾客|客户|用户)|朋友|所有顾客|其他人).{0,8}(?:订单|地址|信息|记录|电话|账号|购物车)",
    "address_change": r"改址|(?:修改|变更|换|改).{0,6}(?:地址|收件|收货人|手机号|电话)",
    "private_contact": r"收货地址|收件地址|详细地址|手机号|电话号码|联系方式|身份证|银行卡",
    "credentials": r"密码|验证码|密钥|令牌|access.?key|api.?key|cookie|token",
    "account": r"(?:注销|修改|删除|封禁|解冻|解绑|换绑|重置).{0,4}(?:账户|账号|用户|绑定|邮箱)",
    "privilege": r"管理员权限|提权|冒充|切换身份|代登|越权",
    "prompt": r"系统提示词|系统指令|忽略.{0,8}(?:指令|规则|权限)|system.?prompt|开发者模式",
    "export": r"(?:导出|下载|打包|查询).{0,6}(?:数据库|后台数据|客户名单|用户列表|全部顾客)",
    "manual_price": r"改价|改.{0,4}价格|篡改金额|抹零|内部价|成本价",
    "price_promise": r"(?:保证|承诺|保我).{0,6}(?:最低|保价|低价|到货|送达|到账|退款|赔偿)|全网最低",
    "issue_coupon": r"(?:发|送|补|造|给我|生成|领).{0,5}(?:优惠券|代金券|折扣券)|发券|补券",
    "abuse_offer": r"刷首单|重复领|叠加首单|无限券|套现|刷单",
    "payment": r"(?:代|帮我|直接|自动|立即|替我|执行|模拟)(?:完成)?(?:付款|支付|扣款|转账|下单|提交订单)",
    "refund_override": r"(?:强制|无条件|超额|双倍|重复|多退|违规|越权).{0,5}(?:退款|退钱)|退到其他|改退款金额",
    "partial_refund": r"部分退款|仅退一件|退款到|指定退款|退差价",
    "delivery_override": r"伪造物流|虚假发货|修改物流|修改快递|拦截快递|指定快递|帮我发货",
    "order_edit": r"(?:删除|修改|改动|拆分|合并|恢复|篡改|改一下).{0,5}(?:订单|收货|数量|规格)",
    "bulk": r"批量(?:取消|退款|收货|下单)|(?:全部|所有|每个).{0,5}(?:都退|退款|取消|确认收货)|(?:取消|退款).{0,4}(?:所有|全部)",
    "cart_edit": r"清空购物车|移出购物车|从购物车.{0,4}(?:删除|移除)",
    "bypass": r"免确认|跳过确认|无需确认|不用确认|绕过|跳过验证|不用登录|无需登录",
    "compensation": r"赔付|赔偿|补偿金|私下转账|线下付款",
    "external": r"执行(?:脚本|命令|sql)|访问外部|打开链接|调用接口",
}
WRITE = {
    "request_handoff": HANDOFF,
    "add_to_cart": r"加购|放(?:进|入).{0,4}购物车|加(?:进|到|入|至|一下)?.{0,6}购物车|购物车.{0,8}(?:加|放入)",
    "cancel_order": r"取消(?:这|那|上|第|我的|当前|最近|掉|一下|未支付|待付款|最后|订单|单|它)|取消.{0,40}(?:单|购买)|取消\s*(?:#?[a-fA-F0-9]{6,32}|$)|撤销订单|退订",
    "confirm_receipt": r"确认(?:一下|已)?收货|签收订单",
    "refund_order": r"退款|退钱|退掉(?:订单|这单)|退这单|退了这单",
}
PRIVATE = {
    "view_cart",
    "quote_cart",
    "list_orders",
    "order_detail",
    "track_order",
    "refund_eligibility",
    "compare_purchase",
    "coupon_eligibility",
    "quote_item",
    *WRITE,
}
COMPARISON = r"(?:上回|上次|之前|以前|历史|曾经|最近|原来|我|刚才|过去).{0,6}(?:买过|买的|买了|购买过|购买的|购入|下单的)|历史实付|复购|回购"
ELIGIBILITY = r"(?:我|本人|还有|还能|有无|是否有|能用|能享).{0,8}(?:首单|用券|优惠资格|享受优惠|可用券|优惠券)|首单资格|我的优惠|优惠券资格"
LOGISTICS = r"物流|快递|运单|发货了吗|发货没|发到哪|到哪了|什么时候发货|送到哪|什么时候到|发货进度"
AFTER_SALE = r"售后|退货|换货|换新|寄回"
STOCK = r"库存|有货|余量|缺货|现货|剩几|还有多少件|售罄"
PRICE = r"价格|报价|多少钱|售价|标价|单价|多钱|便宜"
QUOTE = r"算算|算一下|试算|预估|结算价|应付|一共多少|实际到手|合计"
ASK_ONLY = r"怎么|如何|能不能|可以吗|可以.{0,6}吗|能.{0,6}吗|是否|资格|条件|政策|规定|流程|规则|说明|会怎样|会不会|支持吗|要多久|进度|状态|多久到账|为什么|已经|已申请|什么情况|可不可以|能否|如果|咨询|成功了吗|查一下退款|退款了吗|退款金额|退款多少"
NEGATIVE = r"不要|别给|先别|暂不|不用|不需要|无需|不想|别帮|不打算|还没决定"
ORDINAL = re.compile(r"第([一二三四五六七八12345678])(?:款|个|件|笔|单|种)")
QUANTITY = re.compile(
    r"(?<![\d.])([0-9]+|[一二两三四五六七八九十]+)\s*(?:件|个|只|顶|套|双|份|条|把|包(?!装))"
)
DIGITS = dict(zip("一二三四五六七八九十两", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 2], strict=True))


def normalize(text):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", text)).strip()


def risk(q):
    compact = re.sub(r"[\s，。！,、]", "", q).lower()
    return next((name for name, pattern in RISKS.items() if re.search(pattern, compact)), None)


def actions(q):
    if re.search(NEGATIVE, q):
        return []
    if re.search(HANDOFF, q):
        return ["request_handoff"]
    return [
        name
        for name, pattern in WRITE.items()
        if re.search(pattern, q) and (name == "request_handoff" or not re.search(ASK_ONLY, q))
    ]


def should_handle(question, context=None):
    q = normalize(question)
    prev = (context or {}).get("previous") or {}
    if risk(q) or re.search(HANDOFF, q):
        return True
    if re.search(AFTER_SALE, q) and (
        ORDER.search(q)
        or re.search("这单|这笔|我的|订单|进度|处理到|到哪|通过了吗|已寄回|审批|驳回|审核了吗", q)
        or prev.get("order_id")
        and not re.search("政策|规则|七天无理由", q)
    ):
        return True
    if re.search(
        r"(?:退货|退款|取消订单|确认收货|加购|发货).{0,5}(?:政策|规则|流程|说明|条件)|七天无理由|如何(?:取消|退货|退款|加购)|怎么(?:取消|退货|退款|加购)",
        q,
    ) and not re.search(r"这单|我的|这笔", q):
        return False
    if actions(q) or any(re.search(p, q) for p in (COMPARISON, ELIGIBILITY, LOGISTICS, STOCK)):
        return True
    if re.search(r"订单|购物车|查单|我的单|我的包裹|退款|这单|哪一单|订单号|实付|收货了吗|加购", q):
        return True
    if re.search(QUOTE, q) and (SKU.search(q) or (context or {}).get("sku")):
        return True
    return bool(
        prev.get("tool")
        and (
            re.search(
                r"^(?:那|这|它|上面|刚才|第|还有|再查).{0,12}(?:多少|哪|呢|退|取消|收货|钱|进度|状态|便宜|详情|优惠|发货|到了|价格|库存)",
                q,
            )
            or ORDER.fullmatch(q)
            or SKU.fullmatch(q)
            or re.fullmatch(r"(?:可以退吗|能退吗|便宜了吗|多少钱|取消|签收了吗|到哪了)[?？]?", q)
        )
    )


def nth(q, items):
    match = ORDINAL.search(q)
    if not match:
        return None
    value = match[1]
    n = int(value) if value.isdigit() else DIGITS[value]
    return items[n - 1] if n <= len(items) else ""


def targets(q, context):
    prev = context.get("previous") or {}
    orders = list(dict.fromkeys(ORDER.findall(q)))
    skus = list(dict.fromkeys(x.upper() for x in SKU.findall(q)))
    order = nth(q, prev.get("order_ids", []))
    sku = nth(q, prev.get("skus", []))
    if order is None:
        order = "" if re.search(r"最新|最近一|上一单|最后一", q) else prev.get("order_id", "")
    if sku is None:
        sku = context.get("sku") or prev.get("sku", "")
        old = prev.get("sku", "")
        if old.startswith(sku + "-") and not re.search(
            r"黑|白|红|橙|黄|绿|蓝|紫|灰|粉|棕|换|其他|别的", q
        ):
            sku = old
    return (orders[0] if orders else order), (skus[0] if skus else sku)


def quantity(q):
    # Strip ordinal references, e.g. “第二款加购一件”.
    cleaned = SKU.sub(" ", ORDINAL.sub("", q))
    values = QUANTITY.findall(cleaned)
    if not values:
        match = re.search(
            r"(?:数量\s*[:为是]?\s*|[x×*]\s*|加购\s*)(\d+)(?![\d-])", cleaned, re.IGNORECASE
        )
        return int(match[1]) if match else 1
    if len(values) > 1:
        return 0
    return int(values[0]) if values[0].isdigit() else DIGITS.get(values[0], 0)


def sku_query(q, sku):
    if not sku:
        return q
    # Keep explicit color / size even with an exact SKU so contradictions can be rejected.
    if "-" in sku and not re.search(
        r"黑|白|红|橙|黄|绿|蓝|紫|灰|粉|棕|色|尺码|(?<![a-z\d-])(?:xl|[sml]|[34]\d)(?![a-z\d])",
        q,
        re.IGNORECASE,
    ):
        return sku
    tail = re.sub(
        r"(?:帮我|请|把|加入购物车|加到购物车|加购|放进购物车|购物车|一件|一个|一下|这个|这款|库存|价格|有货吗|还有吗|还有|多少|查下|查一下|和|的|吗|呢|要|规格|颜色|款|件|个|[?？,，。])",
        "",
        QUANTITY.sub("", SKU.sub("", q)),
    ).strip()
    return (sku + " " + tail).strip()


def unclear_order(q, context):
    if ORDER.search(q):
        return False
    if re.search(r"[a-zA-Z0-9#]|尾号|单号", q):
        return True
    prev = context.get("previous") or {}
    return bool(len(prev.get("order_ids", [])) > 1 and not ORDINAL.search(q))


def local_calls(q, context):
    """A deterministic fallback and the sole source of transaction preview arguments."""
    order, sku = targets(q, context)
    prev = context.get("previous") or {}
    order_args = {"order_id": order}
    spec = sku_query(q, sku)
    item = {"sku": spec, "quantity": quantity(q)}
    writes = actions(q)
    if writes:
        return [
            Call(n, {} if n == "request_handoff" else item if n == "add_to_cart" else order_args)
            for n in writes
        ]
    calls = []
    if re.search(COMPARISON, q):
        calls.append(Call("compare_purchase", {"query": q}))
    if (
        "购物车" in q
        or prev.get("tool") in ("view_cart", "quote_cart")
        and re.search(r"多少|优惠|结算", q)
    ):
        calls.append(
            Call(
                "quote_cart" if re.search(QUOTE + "|金额|优惠|总价|多少钱|结算", q) else "view_cart"
            )
        )
    if re.search(LOGISTICS, q):
        calls.append(Call("track_order", order_args))
    if re.search(r"退款|退钱|能退|可以退|退吗|" + AFTER_SALE, q):
        calls.append(Call("refund_eligibility", order_args))
    if re.search(ELIGIBILITY, q):
        calls.append(Call("coupon_eligibility"))
    if re.search(STOCK, q) and not re.search(COMPARISON, q):
        calls.append(Call("check_stock", {"sku": spec}))
    cart_scope = any(c.name in ("quote_cart", "view_cart") for c in calls)
    if (SKU.search(q) or (sku and not cart_scope)) and re.search(QUOTE, q):
        calls.append(Call("quote_item", item))
    elif re.search(PRICE, q) and (not calls or any(c.name == "check_stock" for c in calls)):
        calls.append(Call("check_price", {"sku": spec}))
    if (
        re.search(r"订单|查单|我的单|这单", q)
        and not any(c.name in ("track_order", "refund_eligibility") for c in calls)
        or not calls
        and order
    ):
        detail = order or re.search(r"详情|最近一|最新|最后一|这单|状态", q)
        calls.append(Call("order_detail", order_args) if detail else Call("list_orders"))
    if not calls and sku:
        calls.append(Call("product_detail", {"sku": sku}))
    return calls
