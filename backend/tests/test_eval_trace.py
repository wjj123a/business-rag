import asyncio
import json
import threading
from datetime import timedelta
from time import monotonic

import httpx
from sqlalchemy import select
from test_agent_integration import login, proposal
from test_store_guide import events

from app import agent_provider, agent_runtime, db, eval_trace, guide_model, rag_stream
from app.agent_protocol import Call, Decision, Result, Tool
from app.config import settings
from app.eval_models import EvalSettings, PromptVersion
from app.models import AgentRun, CustomerTurn, ToolCall, utcnow

pytest_plugins = ["test_store_guide"]


def test_unsupported_usage_option_retries_once_without_fabricating_counts(monkeypatch):
    sent = []
    usage = {}

    def respond(request):
        sent.append(json.loads(request.content))
        if len(sent) == 1:
            return httpx.Response(422, json={"error": "Unknown field stream_options"})
        return httpx.Response(
            200, text='data: {"choices":[{"delta":{"content":"yes"}}]}\n\ndata: [DONE]\n\n'
        )

    client = httpx.AsyncClient
    monkeypatch.setattr(settings, "api_base", "https://example.invalid")
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(respond), **kw)
    )

    async def stream():
        payload = {"stream_options": {"include_usage": True}, "stream": True}
        return [chunk async for chunk in rag_stream.stream_payload(payload, usage)]

    assert asyncio.run(stream()) == ["yes"]
    assert len(sent) == 2 and "stream_options" in sent[0] and sent[1] == {"stream": True}
    assert usage == {}


def test_sse_and_agent_cache_usage():
    # Some providers put counters after the finish marker, on a frame without choices.
    raw = {
        "prompt_tokens": 80,
        "completion_tokens": 4,
        "prompt_tokens_details": {"cached_tokens": 16, "private": "hidden"},
        "private": "hidden",
    }
    expected = {"prompt_tokens": 80, "completion_tokens": 4, "cached_tokens": 16}
    assert (
        agent_provider.parse({"choices": [{"message": {"content": "{}"}}], "usage": raw}).usage
        == expected
    )
    assert rag_stream.read_usage({"prompt_cache_hit_tokens": 0}) == {"cached_tokens": 0}
    assert rag_stream.read_usage({"cached_tokens": 100, "prompt_tokens": 3}) == {"prompt_tokens": 3}
    assert rag_stream.read_usage({"cached_tokens": False, "total_tokens": -1}) == {}

    async def request():
        frames = [
            {"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]},
            {"choices": [], "usage": raw},
        ]
        text = "".join("data: " + json.dumps(x) + "\n\n" for x in frames) + "data: [DONE]\n\n"
        transport = httpx.MockTransport(lambda _: httpx.Response(200, text=text))
        async with httpx.AsyncClient(transport=transport) as client:
            usage = {}
            assert [x async for x in rag_stream._events(client, {}, usage)] == ["ok"]
            assert usage == expected

    asyncio.run(request())


def test_live_prompt_is_scoped_and_trace_omits_inputs(site, monkeypatch):
    style = "以具体使用场景开头并且用短句解释"
    with db.SessionLocal.begin() as conn:
        p = PromptVersion(
            shop_id="main", version=2, body=style, stable_prefix=False, actor_id="admin"
        )
        conn.add(p)
        conn.flush()
        conn.add(EvalSettings(shop_id="main", active_id=p.id))
    seen = []

    async def stream(body, usage):
        seen.append(body)
        usage.update(prompt_tokens=90, completion_tokens=8, cached_tokens=40)
        yield "轻行背包容量为 18 升 [1]。"

    monkeypatch.setattr(rag_stream, "stream_payload", stream)
    monkeypatch.setattr(settings, "api_key", "test")
    question = "A1001 的容量是多少"
    lines = events(site, question)
    t = lines[-1]["turn"]
    assert t["mode"] == "model" and style not in str(lines)
    body = seen[0]
    assert body["stream_options"]["include_usage"] is True
    assert body["messages"][0]["content"].startswith(guide_model.SYSTEM)
    data = json.loads(body["messages"][-1]["content"])
    assert next(iter(data)) == "question" and data["shop_style"] == style
    alt = guide_model.payload(question, [], t, data["intent"], prompt=style, stable_prefix=True)
    reordered = json.loads(alt["messages"][-1]["content"])
    assert reordered == data and next(iter(reordered)) == "shop_style"
    with db.SessionLocal.begin() as conn:
        (row,) = eval_trace.recent(conn, "main", 7)
        assert eval_trace.recent(conn, "private", 0) == []
        assert style not in str(row) and question not in str(row)
        assert style not in str(conn.get(CustomerTurn, t["id"]).metrics)
        assert (
            row["input_tokens"] == 90 and row["output_tokens"] == 8 and row["cached_tokens"] == 40
        )
        assert row["id"] == t["trace"]["id"] and row["prompt_version"] == 2
        assert row["streamed"] and row["ttft_ms"] <= row["total_ms"]
        root, *children = row["spans"]
        assert root["parent_id"] is None
        assert all(
            x["parent_id"] == root["id"] and x["start_ms"] + x["ms"] <= root["ms"] + 0.01
            for x in children
        )
        conn.scalar(select(EvalSettings)).active_id = None
    events(site, question)
    assert style not in str(seen[-1])
    with db.SessionLocal() as conn:
        assert eval_trace.recent(conn, "main", 0)[0]["prompt_version"] == 0


def test_verbatim_style_echo_falls_back(site, monkeypatch):
    style = "先简短问候再说明容量"
    with db.SessionLocal.begin() as conn:
        p = PromptVersion(
            shop_id="main", version=1, body=style, stable_prefix=True, actor_id="admin"
        )
        conn.add(p)
        conn.flush()
        conn.add(EvalSettings(shop_id="main", active_id=p.id))

    async def stream(body, usage):
        yield style[:4]
        yield style[4:] + " [1]。"

    monkeypatch.setattr(rag_stream, "stream_payload", stream)
    monkeypatch.setattr(settings, "api_key", "test")
    lines = events(site, "A1001 的容量是多少")
    assert lines[-1]["turn"]["mode"] == "fallback" and style not in str(lines)


def test_follow_up_not_counted_as_original_latency_and_legacy_times_unknown(site):
    who = login(site)
    url, _ = proposal(site, who)
    assert site.post(url, headers=who, json={"decision": "dismiss"}).is_success
    with db.SessionLocal.begin() as conn:
        (row,) = eval_trace.recent(conn, "main", 7)
        assert row["tool_total"] == row["tool_ok"] == 1
        assert row["ttft_ms"] == row["total_ms"] and not row["streamed"]
        assert row["spans"][-1]["name"] == "顾客确认"
        assert row["spans"][-1]["start_ms"] is None
        assert row["status"] == "dismissed"
        run = conn.get(AgentRun, row["id"])
        run.created_at = utcnow() - timedelta(days=9)
        conn.get(CustomerTurn, run.turn_id).metrics = {"private": "hidden"}
        conn.scalar(select(ToolCall)).step = {"name": "hidden", "detail": "hidden", "ms": 1}
    with db.SessionLocal() as conn:
        assert not eval_trace.recent(conn, "main", 7)
        (legacy,) = eval_trace.recent(conn, "main", 30)
        assert legacy["ttft_ms"] is None and legacy["tool_total"] is None
        assert "hidden" not in str(legacy)
        assert all(s["start_ms"] is None for s in legacy["spans"])


def test_parallel_actual_offsets_and_partial_usage(site):
    from types import SimpleNamespace

    from pydantic import BaseModel

    class Empty(BaseModel):
        pass

    barrier = threading.Barrier(2, timeout=2)

    def lookup(*_):
        barrier.wait()
        return Result("private")

    decisions = iter(
        [
            Decision(
                [Call("check_price"), Call("check_stock")],
                usage={"prompt_tokens": 80, "cached_tokens": 12},
            ),
            Decision(select=[1, 2], usage={"prompt_tokens": 10}),
        ]
    )

    class Script:
        async def decide(self, *_):
            return next(decisions)

    t = eval_trace.Timeline(monotonic())
    with t.span("Agent 执行") as branch:
        result = asyncio.run(
            agent_runtime.run(
                SimpleNamespace(shop="main", customer="buyer"),
                "查询",
                tools={key: Tool("test", Empty, lookup) for key in ("check_price", "check_stock")},
                provider=Script(),
                observe=t.agent_observer(branch["id"]),
            )
        )
    m = t.finish({"usage": result.usage}, result.status)
    assert m["tool_ok"] == m["tool_total"] == 2 and "private" not in str(m)
    assert m["reported"] == {"prompt_tokens": 90}
    first, second = (r for r in m["timeline"] if r["name"] in ("查询标价", "核验库存"))
    assert first["parent_id"] == second["parent_id"] == branch["id"]
    assert first["start_ms"] <= second["start_ms"] <= first["start_ms"] + first["ms"] + 0.01
