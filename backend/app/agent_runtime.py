"""Bounded tool loop for transactional questions. Tool results are the answer vocabulary."""

import asyncio
import json
from dataclasses import dataclass
from time import monotonic

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import text

from . import agent_policy as policy
from . import db
from .agent_protocol import LLMProvider, Outcome, Result, Tool
from .agent_provider import TOKEN_KEYS, BudgetReached, ChatProvider

MAX_ROUNDS, MAX_CALLS, MAX_PARALLEL = 3, 8, 4
MODEL_SECONDS, TOOL_SECONDS, TOTAL_SECONDS = 10, 3, 24
LOGIN = "请先登录本店顾客账号，再发一次问题。我只能查询和处理你自己的交易。"
RETRY = "暂时未能核实信息，请稍后重试，或发送“转人工”给商家留言。"
INVALID = "请补充准确的订单尾号、商品规格编号或数量，再试一次。"
CODES = {
    "ok": "已核对业务数据",
    "preview": "仅生成预览，等待本人确认",
    "login": "需顾客登录",
    "invalid_args": "参数未通过校验",
    "unknown_tool": "工具不在注册表内",
    "not_found": "没有匹配的可见记录",
    "clarify": "需要补充条件",
    "blocked": "权限或意图不符",
    "timeout": "工具超时",
    "error": "查询暂不可用",
    "repeat": "阻止重复调用",
}
should_handle = policy.should_handle


def round_ms(start):
    return max(0, int((monotonic() - start) * 1000))


def _read(tool, who, args):
    # No shared ORM connections. All tool sessions end with rollback, including previews.
    with db.SessionLocal() as conn:
        if conn.get_bind().dialect.name == "postgresql":
            conn.execute(text("SET TRANSACTION READ ONLY"))
            conn.execute(text("SET LOCAL statement_timeout = '2500ms'"))
        return tool.run(conn, who, args)


@dataclass
class Observation:
    id: int
    name: str
    result: Result
    args: dict
    code: str

    def for_model(self, aliases):
        # Deliberately omit display text: it may contain order lines, amounts, or a
        # handoff message. IDs and status suffice for selecting and chaining tools.
        data = compact([self])
        data.pop("tool", None)
        if type(self.result.data.get("eligible")) is bool:
            data["eligible"] = self.result.data["eligible"]
        status = self.result.data.get("status")
        if status in ("pending", "paid", "shipped", "completed", "cancelled", "refunded"):
            data["status"] = status
        for k in ("order_id", "order_ids"):
            if k in data:
                data[k] = (
                    aliases.hide(data[k]) if k == "order_id" else [aliases.hide(v) for v in data[k]]
                )
        return {
            "id": self.id,
            "name": self.name,
            "status": self.code,
            "observation": CODES[self.code],
            "data": data,
        }


def compact(results):
    """Only retain bounded, typed pointers. Prices and status must be looked up afresh."""
    state = {}
    for single, many, pattern in (
        ("order_id", "order_ids", policy.ORDER),
        ("sku", "skus", policy.SKU),
    ):
        ids = []
        for obs in results:
            data = obs.result.data
            values = [data.get(single), *(data.get(many) or [])]
            ids.extend(x for x in values if isinstance(x, str) and pattern.fullmatch(x))
        ids = list(dict.fromkeys(ids))[:8]
        if ids:
            state[many] = ids
            if len(ids) == 1:
                state[single] = ids[0]
    if results:
        state["tool"] = results[-1].name
    return state


class Aliases:
    def __init__(self):
        self.ids = {}

    def hide(self, value):
        def token(m):
            original = m[0].lower()
            self.ids.setdefault(original, "ORD" + str(len(self.ids) + 1))
            return self.ids[original]

        return policy.ORDER.sub(token, value)

    def resolve(self, value):
        return next((v for v, t in self.ids.items() if t == value), value)


def request_for_model(q, context, aliases):
    previous = context.get("previous") or {}
    order, sku = policy.targets(q, context)
    return {
        "question": aliases.hide(q),
        "sku": sku,
        "order": aliases.hide(order),
        "previous_tool": previous.get("tool", ""),
        "previous_orders": [aliases.hide(v) for v in previous.get("order_ids", [])[:8]],
        "previous_skus": previous.get("skus", [])[:8],
        "history": [aliases.hide(str(s)[:90]) for s in context.get("history", [])[-2:]],
        "preferences": aliases.hide(str(context.get("preferences") or "")[:120]),
    }


class Loop:
    def __init__(self, who, q, context, tools, provider, observe=None, report=None):
        self.who, self.q, self.context = who, q, context
        self.tools, self.provider = tools, provider
        self.deadline = monotonic() + TOTAL_SECONDS
        self.trace = []
        self.observe = observe
        self.report = report
        self.decision_usage = {}
        self.usage = {}
        self.round = 0
        self.items = []
        self.seen = set()
        self.aliases = Aliases()
        self.local = policy.local_calls(q, context)
        self.write = policy.actions(q)
        self.request = request_for_model(q, context, self.aliases)

    def step(self, name, status, start, detail, round):
        # Keep merchant timing separate from the original public, bounded step summary.
        if self.observe is not None:
            self.observe(name, status, start, round, self.decision_usage)
        elapsed = round_ms(start)
        if self.report is not None:
            self.report(name, status, elapsed, round)
        return {
            "name": name,
            "status": status,
            "ms": elapsed,
            "detail": detail,
            "round": round,
        }

    def timeout(self, seconds):
        return max(0, min(seconds, self.deadline - monotonic()))

    def out(self, text, status, selected=(), preview=None):
        return Outcome(text, self.trace, self.usage, preview, compact(selected), status)

    def guard(self):
        start = monotonic()
        if policy.risk(self.q):
            self.trace.append(
                self.step("policy", "blocked", start, "命中受限请求，未向模型发送", 0)
            )
            return self.out(policy.BLOCKED, "blocked")
        if (
            len(self.write) > 1
            or self.write
            and (
                len(set(policy.ORDER.findall(self.q))) > 1
                or len(set(policy.SKU.findall(self.q))) > 1
            )
        ):
            self.trace.append(
                self.step("policy", "clarify", start, "一次仅接受一个操作和一个目标", 0)
            )
            return self.out("请一次指定一个操作和一个目标，分别确认。", "clarify")
        if not self.who.customer and any(c.name in policy.PRIVATE for c in self.local):
            self.trace.append(self.step("policy", "login", start, "私有交易需要顾客身份", 0))
            return self.out(LOGIN, "login")
        if (
            self.write
            and self.write[0] in ("cancel_order", "refund_order", "confirm_receipt")
            and policy.unclear_order(self.q, self.context)
        ):
            self.trace.append(self.step("policy", "clarify", start, "需指定一笔订单", 0))
            return self.out("请核对并提供本人的完整订单号或至少六位尾号，并说明操作。", "clarify")
        if self.write and policy.ORDINAL.search(self.q):
            order, sku = policy.targets(self.q, self.context)
            if self.write[0] != "request_handoff" and not (
                sku if self.write[0] == "add_to_cart" else order
            ):
                self.trace.append(self.step("policy", "clarify", start, "序号无法唯一定位目标", 0))
                return self.out(INVALID, "clarify")
        self.trace.append(self.step("policy", "ok", start, "限定本店与当前身份，操作只能预览", 0))
        return None

    def relevant(self, name):
        # A previous SKU must not silently turn a whole-cart quote into a single-item
        # quote. A historical comparison already resolves the matching purchase.
        intents = {c.name for c in self.local}
        if name in intents:
            return True
        if intents & {"quote_cart", "view_cart"} and name == "quote_item":
            return False
        return not ("compare_purchase" in intents and name in ("list_orders", "order_detail"))

    def schema(self):
        return [
            t.schema(n)
            for n, t in sorted(self.tools.items())
            if (not t.login or self.who.customer)
            and (not t.write or n in self.write)
            and self.relevant(n)
        ]

    def arguments(self, name, tool, raw):
        if not isinstance(raw, dict) or set(raw) - tool.args.model_fields.keys():
            raise ValueError
        args = tool.args.model_validate(raw, strict=True).model_dump(mode="json")
        if tool.write:
            # Even a model proposing a different valid SKU or order cannot change
            # the user's target or quantity. Always derive the preview locally.
            chosen = next(c for c in self.local if c.name == name)
            return tool.args.model_validate(chosen.args, strict=True).model_dump(mode="json")
        if "order_id" in args:
            value = self.aliases.resolve(args["order_id"])
            direct, _ = policy.targets(self.q, self.context)
            if direct:
                args["order_id"] = direct
            elif value and value not in self.aliases.ids:
                raise ValueError
            else:
                args["order_id"] = value
        if name == "compare_purchase":
            args["query"] = self.q
        if name in ("check_price", "check_stock", "quote_item", "product_detail"):
            skus = policy.SKU.findall(self.q)
            if len(skus) == 1:
                args["sku"] = policy.sku_query(self.q, skus[0])
            if name == "quote_item":
                number = policy.quantity(self.q)
                args = tool.args.model_validate(
                    {**args, "quantity": number}, strict=True
                ).model_dump()
        return args

    async def invoke(self, ident, call):
        start = monotonic()
        tool = self.tools.get(call.name)
        name = call.name if tool else "unknown_tool"
        args = {}

        def observed(code, result=None):
            if code not in CODES:
                code = "error"
            if result is None:
                msg = {"login": LOGIN, "invalid_args": INVALID, "blocked": policy.BLOCKED}.get(
                    code, RETRY
                )
                result = Result(msg, code=code)
            fields = sorted(set(args).intersection(tool.args.model_fields)) if tool else []
            detail = CODES[code] + (" · 参数 " + "、".join(fields) if fields else "")
            return Observation(ident, name, result, args, code), self.step(
                name, code, start, detail, self.round
            )

        if not tool:
            return observed("unknown_tool")
        if not self.relevant(name):
            return observed("blocked")
        if tool.login and not self.who.customer:
            return observed("login")
        if tool.write and (name not in self.write or not self.who.customer):
            return observed("blocked")
        try:
            args = self.arguments(name, tool, call.args)
            key = (name, json.dumps(args, sort_keys=True))
        except (ValidationError, ValueError, TypeError, KeyError):
            return observed("invalid_args")
        if key in self.seen:
            return observed("repeat")
        self.seen.add(key)
        try:
            if self.report is not None:
                self.report(name, "pending", 0, self.round)
            async with asyncio.timeout(self.timeout(TOOL_SECONDS)):
                result = await asyncio.to_thread(_read, tool, self.who, args)
            if result.preview is not None:
                if not tool.write or result.code != "ok":
                    return observed("blocked")
                return observed("preview", result)
            return observed(result.code, result)
        except HTTPException as e:
            code = {
                401: "login",
                403: "blocked",
                404: "not_found",
                409: "clarify",
                422: "invalid_args",
            }.get(e.status_code, "error")
            if code in ("not_found", "clarify", "invalid_args") and isinstance(e.detail, str):
                return observed(code, Result(e.detail[:800], code=code))
            return observed(code)
        except TimeoutError:
            return observed("timeout")
        except Exception:  # noqa: BLE001 -- isolate third-party tool implementations
            # Plugin failures become safe observations. Cancellation still propagates.
            return observed("error")

    async def batch(self, calls):
        calls = calls[: max(0, min(MAX_PARALLEL, MAX_CALLS - len(self.items)))]
        reads = [c for c in calls if c.name not in self.tools or not self.tools[c.name].write]
        writes = [c for c in calls if c not in reads]
        results = await asyncio.gather(
            *(self.invoke(len(self.items) + i + 1, c) for i, c in enumerate(reads))
        )
        for c in writes:
            results.append(await self.invoke(len(self.items) + len(results) + 1, c))
        for item, trace in results:
            self.items.append(item)
            self.trace.append(trace)
        return [item for item, _ in results]

    def render(self, items):
        if not items:
            return self.out(RETRY, "error")
        valid = [x for x in items if x.code in ("ok", "preview")]
        preview = next((x for x in valid if x.code == "preview"), None)
        if preview:
            return self.out(
                "请核对下面的操作和目标。只有点击确认后才会执行。",
                "confirm",
                [preview],
                {
                    "tool": preview.name,
                    "args": preview.args,
                    "snapshot": preview.result.preview,
                    "text": preview.result.text,
                },
            )
        if self.write:
            # If a preview could not be formed, make the lack of action unambiguous.
            items = [x for x in items if x.name in self.write] or items
        if any(x.code == "ok" for x in items):
            status = "ok"
        else:
            status = {
                "login": "login",
                "blocked": "blocked",
                "error": "error",
                "timeout": "error",
            }.get(items[-1].code, "clarify")
        text = "\n\n".join(dict.fromkeys(x.result.text for x in items))
        return self.out(text, status, items)

    async def fallback(self, reason):
        self.trace.append(self.step("fallback", "ok", monotonic(), reason, self.round))
        selected = []
        missing = []
        for c in self.local:
            existing = next(
                (
                    x
                    for x in reversed(self.items)
                    if x.name == c.name and x.code not in ("repeat", "invalid_args", "unknown_tool")
                ),
                None,
            )
            if existing:
                selected.append(existing)
            else:
                missing.append(c)
        if missing and self.timeout(TOOL_SECONDS) > 0:
            selected.extend(await self.batch(missing))
        return self.render(
            selected
            or [x for x in self.items if x.code in ("ok", "preview", "clarify", "not_found")]
        )

    async def run(self):
        denied = self.guard()
        if denied:
            return denied
        if self.write == ["request_handoff"]:
            return await self.fallback("人工留言仅在本店处理")
        schema = self.schema()
        label = self.provider.label if isinstance(self.provider, ChatProvider) else "自定义模型"
        for self.round in range(1, MAX_ROUNDS + 1):
            start = monotonic()
            if len(self.items) >= MAX_CALLS or self.timeout(TOTAL_SECONDS) <= 0:
                break
            self.decision_usage = {}
            try:
                observations = [x.for_model(self.aliases) for x in self.items]
                async with asyncio.timeout(self.timeout(MODEL_SECONDS)):
                    decision = await self.provider.decide(self.request, schema, observations)
            except Exception as exc:  # noqa: BLE001 -- isolate provider implementations
                code = (
                    "budget"
                    if isinstance(exc, BudgetReached)
                    else "timeout"
                    if isinstance(exc, TimeoutError)
                    else "error"
                )
                self.trace.append(
                    self.step(
                        "planner", code, start, label + " · 规划不可用，保留已核实结果", self.round
                    )
                )
                return await self.fallback("使用本地规则核对请求")
            tokens = []
            for k, v in decision.usage.items():
                if k in TOKEN_KEYS and type(v) is int and v >= 0:
                    self.decision_usage[k] = v
                    self.usage[k] = self.usage.get(k, 0) + v
                    tokens.append(
                        {
                            "prompt_tokens": "输入",
                            "completion_tokens": "输出",
                            "total_tokens": "合计",
                            "cached_tokens": "缓存命中",
                        }[k]
                        + str(v)
                    )
            summary = label + (" · Token " + "、".join(tokens) if tokens else "") + " · "
            if not decision.calls:
                by_id = {x.id: x for x in self.items}
                selected = [
                    by_id[i]
                    for i in dict.fromkeys(decision.select)
                    if i in by_id and by_id[i].code in ("ok", "clarify", "not_found")
                ]
                self.trace.append(
                    self.step(
                        "planner",
                        "ok",
                        start,
                        summary + f"选择 {len(selected)} 项已核对结果",
                        self.round,
                    )
                )
                if (
                    not selected
                    or self.write
                    or any(c.name not in {x.name for x in selected} for c in self.local)
                ):
                    return await self.fallback("核对必要查询并补齐遗漏")
                return self.render(selected)
            count = min(MAX_PARALLEL, len(decision.calls), MAX_CALLS - len(self.items))
            self.trace.append(
                self.step("planner", "ok", start, summary + f"计划 {count} 项工具调用", self.round)
            )
            batch = await self.batch(decision.calls)
            if any(x.code == "preview" for x in batch):
                return self.render(batch)
            if all(x.code == "repeat" for x in batch):
                return await self.fallback("检测到重复调用，停止规划")
        return await self.fallback("达到规划轮数、工具数或时限，停止规划")


async def run(
    who,
    question: str,
    context: dict | None = None,
    *,
    tools: dict[str, Tool] | None = None,
    provider: LLMProvider | None = None,
    observe=None,
    report=None,
) -> Outcome:
    from .agent_tools import TOOLS

    registry = {**TOOLS, **(tools or {})}
    return await Loop(
        who,
        policy.normalize(question),
        context or {},
        registry,
        provider or ChatProvider(),
        observe,
        report,
    ).run()
