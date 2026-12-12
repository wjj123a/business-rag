"""Buyer-facing streams, projections, replay, and early disconnects."""

import asyncio
import json
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from time import monotonic, sleep
from uuid import uuid4

import pytest
from sqlalchemy import select
from starlette.requests import ClientDisconnect
from test_agent_integration import login, merchant
from test_commerce import S, basket, checkout, ok
from test_store_guide import GUEST, ROOT, events

from app import agent_runtime, agent_tools, db, guide
from app.agent_protocol import Result
from app.models import CustomerTurn, ToolCall

pytest_plugins = ["test_store_guide"]


def test_public_retrieval_sse_has_a_real_step_and_no_new_work_on_replay(site):
    payload = {"question": "比较 A1001 和 B2001，有图片和视频吗", "request_key": str(uuid4())}

    def send():
        r = site.post(ROOT + "/ask", headers={**GUEST, "Accept": "text/event-stream"}, json=payload)
        return [json.loads(x.removeprefix("data: ")) for x in r.iter_lines() if x]

    events = send()
    assert [e["type"] for e in events] == ["start", "progress", "step", "done"]
    assert events[2]["step"]["name"] == "公开资料检索"
    assert events[0]["turn_id"] == events[3]["turn"]["id"]
    assert events[2]["step"] == events[3]["turn"]["trace"]["steps"][0]
    assert [e["type"] for e in send()] == ["start", "done"]


def test_sse_live_steps_match_public_trace_and_replay_is_idempotent(site):
    who = login(site)
    key = str(uuid4())
    question = "帮我把 B2001-02 加入购物车"
    r = site.post(
        ROOT + "/ask",
        headers={**who, "Accept": "text/event-stream"},
        json={"request_key": key, "question": question},
    )
    assert r.is_success and r.headers["content-type"].startswith("text/event-stream")
    assert r.headers["x-accel-buffering"] == "no"
    assert "no-store" in r.headers["cache-control"]
    assert not guide.wants_sse("application/x-ndjson, text/event-stream;q=0")
    assert r.text.endswith("\n\n")
    frames = r.text.strip().split("\n\n")
    assert all(f.startswith("data: ") for f in frames)
    lines = [json.loads(f.removeprefix("data: ")) for f in frames]
    assert lines[0]["type"] == "start" and lines[-1]["type"] == "done"
    assert any("加入购物车" in e.get("text", "") for e in lines if e["type"] == "progress")
    turn = lines[-1]["turn"]
    steps = [e["step"] for e in lines if e["type"] == "step"]
    assert steps and steps == turn["trace"]["steps"]
    assert all(set(s) == {"name", "status", "detail", "round", "ms"} for s in steps)
    assert all(word not in str(steps) for word in ("B2001", "sku", "参数", "quantity"))
    assert turn["action"]["review"] == {
        "kind": "cart",
        "quantity": 1,
        "before": 0,
        "unit_price": 39900,
        "total": 39900,
    }

    replay = events(site, question, who, request_key=key)
    assert [e["type"] for e in replay] == ["start", "done"]
    action = turn["action"]["id"]
    assert replay[-1]["turn"]["action"]["id"] == action
    for _ in range(2):
        decision = site.post(ROOT + "/actions/" + action, headers=who, json={"decision": "confirm"})
        assert ok(decision)["status"] == "confirmed"
    assert ok(site.get(S + "/cart", headers=who))[0]["quantity"] == 1

    # A pre-existing trace with arbitrary labels and detail must also be filtered.
    with db.SessionLocal.begin() as conn:
        row = conn.scalar(select(ToolCall))
        row.step = dict(row.step, name="PRIVATE_TOOL", status="PRIVATE_CODE", detail="PRIVATE_RAW")
    history = ok(site.get(ROOT + "/sessions/" + lines[0]["session_id"], headers=who))
    assert "PRIVATE_" not in str(history)


def test_order_cards_scoped_and_reloaded_on_history_and_replay(site):
    who = login(site)
    p = ok(site.get(S + "/products"))[0]
    quote = ok(site.post(S + "/quote", headers=who, json=basket(p)))
    data = checkout(p, expected_total=quote["total"], recipient="保密姓名", address="保密收件点")
    oid = ok(site.post(S + "/orders", headers=who, json=data))["id"]
    ok(site.post(f"{S}/orders/{oid}/pay", headers=who))
    q, key = f"请帮我查询尾号 {oid[-8:]} 的订单物流进度。", str(uuid4())
    lines = events(site, q, who, request_key=key)
    path = ROOT + "/sessions/" + lines[0]["session_id"]
    (card,) = lines[-1]["turn"]["orders"]
    assert card["tail"] == oid[-8:] and card["total"] == quote["total"]
    assert card["status"] == "paid" and card["after_sale"] is None
    assert [e["status"] for e in card["events"]] == ["pending", "paid"]
    assert card["items"][0]["name"] == p["name"]
    assert set(card["items"][0]) == {"image", "label", "name", "quantity"}
    assert all(secret not in str(lines) for secret in ("保密", oid, data["request_key"]))
    refund = events(site, f"请帮我退款这笔订单 {oid[-8:]}", who)[-1]["turn"]
    assert refund["action"]["review"] == {
        "kind": "order",
        "tail": oid[-8:],
        "status": "paid",
        "total": quote["total"],
    }

    other = login(site, "another")
    for headers in (GUEST, other):
        assert site.get(path, headers=headers).status_code == 404
        assert not events(site, q, headers)[-1]["turn"].get("orders")
    cross_shop = path.replace("/main/", "/private/")
    assert site.get(cross_shop, headers=login(site, code="private")).status_code == 404

    ok(site.post(f"/api/merchant/main/orders/{oid}/ship", headers=merchant()))
    case = {"kind": "return", "request_key": str(uuid4()), "reason": "外包装存在破损"}
    ok(site.post(f"{S}/orders/{oid}/returns", headers=who, json=case))
    (turn,) = ok(site.get(path, headers=who))
    (current,) = turn["orders"]
    assert current["status"] == "shipped"
    assert current["after_sale"] == {"kind": "return", "status": "requested"}
    assert current["events"][-1]["status"] == "shipped"
    assert all(secret not in str(current) for secret in ("保密", "破损", "note", oid))
    assert events(site, q, who, request_key=key)[-1]["turn"]["orders"] == [current]


def test_concurrent_sessions_do_not_share_tool_updates(site, monkeypatch):
    barrier = threading.Barrier(2)

    def wrap(tool):
        def run(*args):
            barrier.wait(timeout=2)
            return tool.run(*args)

        return replace(tool, run=run)

    for name in ("check_stock", "list_orders"):
        monkeypatch.setitem(agent_tools.TOOLS, name, wrap(agent_tools.TOOLS[name]))
    who = login(site)
    with ThreadPoolExecutor(2) as workers:
        a = workers.submit(events, site, "B2001-02 有库存吗", who)
        b = workers.submit(events, site, "查一下我的订单", who)
        stock, orders = a.result(), b.result()
    assert stock[0]["session_id"] != orders[0]["session_id"]
    for frames, want, exclude in (
        (stock, "核验库存", "查找订单"),
        (orders, "查找订单", "核验库存"),
    ):
        steps = [e["step"] for e in frames if e["type"] == "step"]
        assert any(s["name"] == want and s["status"] == "ok" for s in steps)
        assert exclude not in str(frames)
        path = ROOT + "/sessions/" + frames[0]["session_id"]
        assert ok(site.get(path, headers=who))[0]["trace"]["steps"] == steps


def test_live_tool_progress_and_disconnect_allow_retry(site, monkeypatch):
    entered, release = threading.Event(), threading.Event()

    def slow(*_):
        entered.set()
        release.wait(2)
        return Result("late")

    tool = agent_tools.TOOLS["check_stock"]
    monkeypatch.setitem(agent_tools.TOOLS, "check_stock", replace(tool, run=slow))

    async def scenario():
        who = guide.Owner("main", "g:disconnect", None)
        data = guide.Ask(question="B2001-02 有库存吗", request_key=uuid4())
        tid, sid, replay = guide.begin(who, data)
        stream = guide.generate(who, data, tid, sid, replay, monotonic(), sse=True)
        try:
            async for frame in stream:
                line = json.loads(frame.removeprefix("data: "))
                if line["type"] == "progress" and "核验库存" in line["text"]:
                    break
            else:
                raise AssertionError("tool never announced")
            assert await asyncio.to_thread(entered.wait, 1)
            await stream.aclose()
            with db.SessionLocal() as conn:
                assert not conn.get(CustomerTurn, tid)
            retry, _, replay = guide.begin(who, data)
            assert retry != tid and replay is None
            guide.abandon(retry)
        finally:
            release.set()
            await stream.aclose()

    asyncio.run(scenario())


def test_disconnect_before_sse_headers_releases_slot_and_pending_request(site, monkeypatch):
    async def disconnect(_):
        raise OSError("connection closed")

    async def scenario():
        who = guide.Owner("main", "g:never-started", None)
        data = guide.Ask(question="我的订单", request_key=uuid4())
        tid, sid, replay = guide.begin(who, data)
        stream = guide.generate(who, data, tid, sid, replay, monotonic(), sse=True)
        response = guide.GuideResponse(stream, pending_id=tid, media_type="text/event-stream")
        assert guide.slots.acquire(blocking=False)
        with pytest.raises(ClientDisconnect):
            await response({"type": "http", "asgi": {"spec_version": "2.4"}}, None, disconnect)
        assert guide.slots.acquire(blocking=False)
        with db.SessionLocal() as conn:
            assert not conn.get(CustomerTurn, tid)

    monkeypatch.setattr(guide, "slots", threading.BoundedSemaphore(1))
    asyncio.run(scenario())


def test_tool_timeout_reports_no_late_result(site, monkeypatch):
    def slow(*_):
        sleep(0.05)
        return Result("PRIVATE_LATE")

    tool = agent_tools.TOOLS["check_stock"]
    monkeypatch.setitem(agent_tools.TOOLS, "check_stock", replace(tool, run=slow))
    monkeypatch.setattr(agent_runtime, "TOOL_SECONDS", 0.01)
    lines = events(site, "B2001-02 有库存吗")
    assert any(e.get("step", {}).get("status") == "timeout" for e in lines)
    assert "PRIVATE_LATE" not in str(lines) and not lines[-1]["turn"].get("action")
