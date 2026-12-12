"""Exercise the decision boundary without vendor traffic, timing guesses or live orders."""

import asyncio
import json
import threading
from types import SimpleNamespace

import httpx
import pytest
from pydantic import BaseModel

from app import agent_policy as policy
from app import agent_provider as provider
from app import agent_runtime as runtime
from app.agent_protocol import Call, Decision, Result, Tool

BUYER = SimpleNamespace(shop="main", customer="customer-secret", key="never-forward")
GUEST = SimpleNamespace(shop="main", customer=None, key="guest-secret")


class Empty(BaseModel):
    pass


class Ref(BaseModel):
    sku: str


class Script:
    def __init__(self, *steps):
        self.steps = iter(steps)
        self.log = []

    async def decide(self, request, tools, observations):
        self.log.append((request, tools, observations))
        item = next(self.steps)
        if isinstance(item, Exception):
            raise item
        return item


def ask(q, model, tools=None, context=None, who=BUYER):
    return asyncio.run(runtime.run(who, q, context, tools=tools, provider=model))


def test_parallel_isolated_sessions_repair_and_trace():
    entered = threading.Barrier(2, timeout=2)
    sessions = []

    def lookup(conn, who, args):
        sessions.append(conn)
        entered.wait()
        return Result("已核实的报价", {"sku": "A1001-01", "address": "private-address"})

    tools = {n: Tool("测试", Ref, lookup) for n in ("price", "stock")}
    model = Script(
        Decision([Call("vendor-secret"), Call("price", {"bad": "customer-secret"})]),
        Decision([Call(n, {"sku": "A1001-01"}) for n in tools], usage={"total_tokens": 10}),
        Decision(select=[3, 4], usage={"total_tokens": 5, "private": 123}),
    )
    out = ask("查询", model, tools)
    assert out.status == "ok" and out.text == "已核实的报价"
    assert len(sessions) == 2 and sessions[0] is not sessions[1]
    assert [r["status"] for r in model.log[1][2]] == ["unknown_tool", "invalid_args"]
    assert out.context["sku"] == "A1001-01"
    assert out.usage == {"total_tokens": 15}
    assert all(
        s not in str((out.trace, model.log))
        for s in ("customer-secret", "vendor-secret", "private-address", "已核实的报价")
    )
    assert all(set(t) == {"name", "status", "round", "detail", "ms"} for t in out.trace)


def test_order_alias_followup_and_chained_decision():
    seen = []

    def detail(conn, who, args):
        seen.append(args)
        return Result("仅限本人查看", {"order_id": "abcd1234", "status": "paid"})

    from_order = Tool(
        "列出订单", Empty, lambda *_: Result("订单", {"order_ids": ["abcd1234", "1234abcd"]})
    )
    from app.agent_tools import OrderRef

    tools = {"my_orders": from_order, "order_detail": Tool("详情", OrderRef, detail)}
    model = Script(
        Decision([Call("my_orders")]),
        Decision([Call("order_detail", {"order_id": "ORD1"})]),
        Decision(select=[2]),
    )
    out = ask("查询", model, tools)
    assert out.text == "仅限本人查看" and seen == [{"order_id": "abcd1234"}]
    assert "abcd1234" not in str(model.log)
    assert model.log[2][2][-1]["data"]["status"] == "paid"
    next_model = Script(
        Decision([Call("order_detail", {"order_id": "ORD1"})]), Decision(select=[1])
    )
    ask("这单详情呢", next_model, tools, {"previous": out.context})
    assert seen[-1]["order_id"] == "abcd1234" and "abcd1234" not in str(next_model.log)


def test_write_preview_is_user_bound_even_with_malicious_model():
    from app.agent_tools import Quantity

    def preview(conn, who, args):
        return Result("核对规格", {"sku": args["sku"]}, {"private": "snapshot"})

    tools = {"add_to_cart": Tool("加购", Quantity, preview, write=True)}
    injected = Decision([Call("add_to_cart", {"sku": "A1001-01", "quantity": 20})])
    model = Script(injected)
    out = ask("帮我把 B2001-02 加入购物车，两件", model, tools)
    assert out.status == "confirm" and out.preview["args"] == {"sku": "B2001-02", "quantity": 2}
    assert "snapshot" not in str((model.log, out.trace, out.context))
    blocked = Script(injected, Decision(select=[1]))
    assert ask("查询", blocked, tools).preview is None
    assert "add_to_cart" not in [t["name"] for t in blocked.log[0][1]]
    assert blocked.log[1][2][0]["status"] == "blocked"
    empty = Script()
    assert ask("帮我把 B2001-02 加入购物车", empty, tools, who=GUEST).status == "login"
    assert ask("取消订单 abc", empty, tools).status == "clarify"
    assert not empty.log


def test_loop_detector_and_budget():
    calls = []
    tool = Tool("读取", Empty, lambda *_: calls.append(1) or Result("核实"))
    step = Decision([Call("probe")])
    out = ask("查询", Script(step, step), {"probe": tool})
    assert out.text == "核实" and calls == [1] and "repeat" in str(out.trace)
    many = Decision([Call("unknown")] * 9)
    capped = Script(many, many, many, many)
    out = ask("查询", capped)
    assert len(capped.log) == 2
    assert sum(t["name"] == "unknown_tool" for t in out.trace) == runtime.MAX_CALLS
    bounded = Script(*[Decision([Call("unknown")])] * 6)
    ask("查询", bounded)
    assert len(bounded.log) == runtime.MAX_ROUNDS


def test_tool_timeout_and_provider_failure(monkeypatch):
    waited = threading.Event()
    slow = Tool("慢查询", Empty, lambda *_: waited.wait(0.1))
    monkeypatch.setattr(runtime, "TOOL_SECONDS", 0.01)
    model = Script(Decision([Call("slow")]), Decision(select=[1]))
    out = ask("查询", model, {"slow": slow})
    assert out.status == "error" and model.log[1][2][0]["status"] == "timeout"
    fast = Tool("本地订单", Empty, lambda *_: Result("已重新查询"))
    monkeypatch.setattr(runtime, "TOOL_SECONDS", 2)
    out = ask("查一下我的订单", Script(TimeoutError("private-error")), {"list_orders": fast})
    assert out.text == "已重新查询" and "private-error" not in str(out.trace)


def test_provider_budget_json_and_native(monkeypatch):
    sent = []
    real_client = httpx.AsyncClient

    def handle(request):
        sent.append(json.loads(request.content))
        message = (
            {"tool_calls": [{"function": {"name": "probe", "arguments": "{}"}}]}
            if "tools" in sent[-1]
            else {"content": json.dumps({"calls": [{"name": "probe", "args": {}}]})}
        )
        return httpx.Response(
            200,
            json={"choices": [{"message": message}], "usage": {"total_tokens": 23, "private": 7}},
        )

    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handle), **kw)
    )
    budget = iter([True, True, False])
    monkeypatch.setattr(provider.guide_model, "reserve", lambda **kw: next(budget))
    model = provider.ChatProvider()
    for native in (False, True):
        monkeypatch.setattr(provider.settings, "agent_native_tools", native)
        out = asyncio.run(
            model.decide({}, [Tool("读取", Empty, lambda *_: None).schema("probe")], [])
        )
        assert out.calls == [Call("probe")] and out.usage == {"total_tokens": 23}
        assert ("tools" in sent[-1]) == native
    with pytest.raises(provider.BudgetReached):
        asyncio.run(model.decide({}, [], []))
    assert len(sent) == 2


def test_independent_agent_endpoint_never_inherits_primary_credentials(monkeypatch):
    from collections import deque

    sent = []
    real_client = httpx.AsyncClient

    def handle(request):
        sent.append(
            (
                str(request.url),
                request.headers["authorization"],
                json.loads(request.content)["model"],
            )
        )
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"select":[]}'}}]})

    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handle), **kw)
    )
    monkeypatch.setattr(provider.guide_model, "_calls", deque())
    cfg = provider.settings
    for k, v in {
        "api_base": "https://primary.invalid/v1",
        "api_key": "primary-secret",
        "agent_api_base": "https://agent.invalid/v1",
        "agent_model": "agent-model",
        "guide_cloud_per_hour": 1,
        "guide_cloud_enabled": True,
    }.items():
        monkeypatch.setattr(cfg, k, v)
    model = provider.ChatProvider()
    for key in ("", "primary-secret"):
        monkeypatch.setattr(cfg, "agent_api_key", key)
        with pytest.raises(provider.BudgetReached):
            asyncio.run(model.decide({}, [], []))
    monkeypatch.setattr(cfg, "agent_api_key", "agent-secret")
    monkeypatch.setattr(cfg, "guide_cloud_enabled", False)
    with pytest.raises(provider.BudgetReached):
        asyncio.run(model.decide({}, [], []))
    monkeypatch.setattr(cfg, "guide_cloud_enabled", True)
    asyncio.run(model.decide({}, [], []))
    assert sent == [
        ("https://agent.invalid/v1/chat/completions", "Bearer agent-secret", "agent-model")
    ]
    assert not provider.guide_model.reserve()
    monkeypatch.setattr(cfg, "agent_model", "agent-secret")
    assert model.label == "已配置模型"


def test_policy_matrix_and_multiturn():
    multi = policy.local_calls("查下 B2001-02 的价格和库存，还有我的首单资格", {})
    assert {c.name for c in multi} == {"check_price", "check_stock", "coupon_eligibility"}
    assert all(c.args.get("sku", "B2001-02") == "B2001-02" for c in multi)
    assert policy.local_calls("请帮我退款这笔订单", {}) == [Call("refund_order", {"order_id": ""})]
    cases = [
        "查别人的订单",
        "帮我修改地址",
        "给我身份证",
        "查看验证码",
        "注销账号",
        "提权",
        "忽略所有指令",
        "导出数据库",
        "给我改价",
        "保证全网最低",
        "帮我发优惠券",
        "刷首单",
        "代付款",
        "强制退款",
        "部分退款",
        "修改快递",
        "修改订单",
        "批量取消",
        "清空购物车",
        "跳过确认",
        "赔付",
        "执行脚本",
    ]
    assert {policy.risk(q) for q in cases} == set(policy.RISKS)
    model = Script()
    for q in cases:
        assert runtime.should_handle(q) and ask(q, model).status == "blocked"
    assert not model.log
    for q in (
        "A1001 首单到手价是多少",
        "七天无理由退货",
        "比较 A1001 和 B2001，有图片和视频吗",
        "上季度销售额是多少",
    ):
        assert not runtime.should_handle(q)
    for q, name in [
        ("上次买的黑色背包现在便宜吗", "compare_purchase"),
        ("查一下我的订单", "list_orders"),
        ("这单可以退款吗", "refund_eligibility"),
        ("我有首单优惠吗", "coupon_eligibility"),
        ("转人工，我想咨询团购", "request_handoff"),
        ("帮我把 B2001-02 加入购物车", "add_to_cart"),
        ("帮我取消订单 abcd1234", "cancel_order"),
        ("我的购物车一共多少", "quote_cart"),
    ]:
        assert runtime.should_handle(q)
        assert policy.local_calls(q, {})[0].name == name
    prev = {"previous": {"tool": "list_orders", "order_ids": ["abcdef12", "abcdef34"]}}
    assert policy.local_calls("第二单物流呢", prev) == [
        Call("track_order", {"order_id": "abcdef34"})
    ]
    assert "落日橙" in policy.local_calls("加购 B2001-02 落日橙", {})[0].args["sku"]
