from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import pytest
from sqlalchemy import select
from test_agent_integration import merchant

from app import auth, db, eval_engine, eval_jobs
from app.eval_metrics import estimate, summary, trace_summary
from app.eval_models import EvalRun, PromptActivation
from app.eval_settings import active_prompt
from app.models import CustomerTurn, ShopOrder, User, utcnow

pytest_plugins = ["test_store_guide"]
P = "/api/merchant/main/eval"


def send(c, path, body, method="post"):
    r = c.request(method, P + path, json=body, headers=merchant())
    assert r.is_success, (r.status_code, r.text)
    return r.json()


def get(c, path):
    r = c.get(P + path, headers=merchant())
    assert r.is_success, r.text
    return r.json()


def test_fixed_run_review_and_frozen_cases(site):
    c = site
    overview = get(c, "/overview")
    assert len(overview["cases"]) >= 24 and overview["active_id"] == "default"
    custom = send(
        c, "/cases", {"kind": "product", "question": "B2001 是什么？", "expected": ["A1001"]}
    )
    ids = ["guide-01", custom["id"]]
    r = send(c, "/runs", {"name": "基准", "case_ids": ids})
    assert r["status"] == "queued"
    assert c.post(P + "/runs", headers=merchant(), json={"name": "重复"}).status_code == 409
    assert eval_jobs.once() and not eval_jobs.once()
    report = get(c, "/runs/" + r["id"])
    assert report["done"] == 2 and report["status"] == "completed"
    assert report["summary"]["pass_rate"] == 0.5
    assert report["summary"]["counts"]["recall"] == 2 and report["summary"]["cost"] is None
    bad = report["results"][1]
    assert not bad["passed"] and bad["detail"]
    path = "/results/" + bad["id"] + "/review"
    send(c, path, {"review": "pass", "note": "需要修订预期依据"}, "put")
    current = get(c, "/overview")["runs"][0]["summary"]
    assert (
        current["reviewed"] == 1 and current["human_pass_rate"] == 1 and current["pass_rate"] == 0.5
    )
    r2 = send(c, "/runs", {"name": "同题对照", "k": 1, "case_ids": list(reversed(ids))})
    assert r2["dataset_hash"] == r["dataset_hash"]
    send(c, "/runs/" + r2["id"] + "/cancel", {})
    send(c, "/cases/guide-01", {"enabled": False}, "put")
    assert not eval_jobs.once() and get(c, "/runs/" + r2["id"])["status"] == "cancelled"
    assert (
        c.post(P + "/runs", headers=merchant(), json={"name": "停用", "case_ids": ids}).status_code
        == 422
    )
    assert get(c, "/runs/" + r["id"])["results"][0]["case"]["enabled"]
    with db.SessionLocal() as conn:
        assert conn.scalar(select(CustomerTurn)) is None and conn.scalar(select(ShopOrder)) is None


def test_prompt_switch_conflict_private_data_and_shop_scope(site):
    c = site
    h = merchant()
    assert c.get(P + "/overview").status_code == 401
    assert c.get(P.replace("main", "private") + "/overview", headers=h).status_code == 403
    assert c.post(P + "/prompts", headers=h, json={"body": "联系 13800000000"}).status_code == 422
    v = send(c, "/prompts", {"body": "先说适用场景", "stable_prefix": False})
    path = "/prompts/" + v["id"] + "/activate"
    assert get(c, "/overview")["active_id"] == "default"
    send(c, path, {"expected_id": "default"})
    assert c.post(P + path, headers=h, json={"expected_id": "default"}).status_code == 409
    with db.SessionLocal.begin() as conn:
        assert (
            active_prompt(conn, "main") == v and active_prompt(conn, "private")["id"] == "default"
        )
        other = User(username="other", is_admin=True, workspace_id="private")
        conn.add(other)
        conn.flush()
        other_h = {"Authorization": "Bearer " + auth.session_response(other)["token"]}
    send(c, "/prompts/default/activate", {"expected_id": v["id"]})
    assert get(c, "/overview")["active_id"] == "default"
    r = send(c, "/runs", {"name": "隔离", "case_ids": ["guide-01"], "prompt_id": v["id"]})
    assert eval_jobs.once()
    rid = get(c, "/runs/" + r["id"])["results"][0]["id"]
    with db.SessionLocal() as conn:
        assert len(conn.scalars(select(PromptActivation)).all()) == 2
    for method, url, body in [
        ("GET", "/runs/" + r["id"], None),
        ("POST", path, {"expected_id": "default"}),
        ("PUT", "/results/" + rid + "/review", {"review": "pass"}),
        ("POST", "/runs/" + r["id"] + "/cancel", {}),
    ]:
        assert (
            c.request(
                method, P.replace("main", "private") + url, json=body, headers=other_h
            ).status_code
            == 404
        )
    assert get(c, "/traces") == {"items": [], "summary": trace_summary([])}


def test_queue_claim_race_and_interrupted_job(site):
    h = merchant()

    def start(_):
        return site.post(
            P + "/runs", headers=h, json={"name": "并发", "case_ids": ["guide-01"]}
        ).status_code

    with ThreadPoolExecutor(2) as pool:
        assert sorted(pool.map(start, range(2))) == [202, 409]
        claimed = [v for v in pool.map(lambda _: eval_jobs.claim(), range(2)) if v]
    assert len(claimed) == 1
    with db.SessionLocal.begin() as conn:
        conn.get(EvalRun, claimed[0]).updated_at = utcnow() - timedelta(hours=1)
    assert not eval_jobs.once()
    assert get(site, "/runs/" + claimed[0])["status"] == "failed"


def test_usage_coverage_and_nearest_rank():
    rates = {"input": 2, "cached": 1, "output": 10}
    m = {"input_tokens": 1000, "output_tokens": 100, "cached_tokens": 400}
    assert estimate(m, rates) == pytest.approx(0.0026)
    assert estimate({**m, "cached_tokens": None}, rates) is None
    assert estimate({**m, "cached_tokens": 1001}, rates) is None
    assert estimate(m, {}) is None
    paired = summary([m, {"input_tokens": 5000}, {"input_tokens": 3000, "cached_tokens": 0}])
    assert paired["cache_share"] == 0.1 and paired["counts"]["cache_share"] == 2
    s = summary([{"total_ms": i} for i in range(1, 21)] + [{"ttft_ms": 3}])
    assert (s["total_p50"], s["total_p95"], s["ttft_p50"], s["counts"]["ttft_ms"]) == (10, 19, 3, 1)
    assert (
        trace_summary([{"tool_ok": 1, "tool_total": 1}, {"tool_ok": 1, "tool_total": 3}])["tool"]
        == 0.5
    )


def test_cloud_limit_and_cost_snapshot(site, monkeypatch):
    caps = eval_engine.describe()
    monkeypatch.setattr(eval_engine, "describe", lambda: {**caps, "cloud_available": True})
    assert (
        site.post(P + "/runs", headers=merchant(), json={"name": "全量", "cloud": True}).status_code
        == 422
    )
    send(site, "/rates", {"input": 2, "output": 10, "cached": 1}, "put")
    r = send(site, "/runs", {"name": "费用快照", "cloud": True, "case_ids": ["guide-01"]})
    send(site, "/rates", {}, "put")

    def fake(case, config):
        return {
            "answer": "ok",
            "passed": True,
            "metrics": {"input_tokens": 1000, "output_tokens": 100, "cached_tokens": 400},
        }

    monkeypatch.setattr(eval_engine, "evaluate", fake)
    assert eval_jobs.once()
    assert get(site, "/runs/" + r["id"])["summary"]["cost"] == pytest.approx(0.0026)


def test_partial_match_is_a_hit_not_full_recall():
    scores = summary([{"recall": 0.5}, {"recall": 0}, {"recall": None}])
    assert scores["hit_rate"] == 0.5 and scores["counts"]["hit_rate"] == 2
    assert scores["recall"] == 0.25
    assert summary([{}])["hit_rate"] is None


def test_owned_rag_trace_is_redacted_scoped_and_addressable(site):
    from app.models import ChatMessage, ChatSession, KnowledgeBase, QaRun

    with db.SessionLocal.begin() as conn:
        conn.add(User(id="peer", username="peer", is_admin=True, workspace_id="main"))
        conn.add_all(KnowledgeBase(id=s, shop_id=s) for s in ("main", "private"))
        for key, owner, shop in [
            ("old", "admin", "main"),
            ("live", "admin", "main"),
            ("hidden", "peer", "main"),
            ("foreign", "admin", "private"),
        ]:
            conn.add(ChatSession(id=key, user_id=owner, kb_id=shop, title="敏感会话"))
            for msg in ("question", "answer"):
                conn.add(ChatMessage(id=msg + key, session_id=key, content="敏感原文"))
            stages = {
                "rewrite": {
                    "status": "done",
                    "changed": True,
                    "count": 2,
                    "ms": 0,
                    "engine": "敏感路径",
                },
                "keyword": {"status": "done", "engine": "Elasticsearch", "ms": 9.5, "count": 0},
                "vector": {"status": "off"},
                "rerank": {"status": "fallback", "ms": 80, "count": 2},
            }
            conn.add(
                QaRun(
                    id=key,
                    user_id=owner,
                    request_key="key" + key,
                    question_id="question" + key,
                    answer_id="answer" + key,
                    status="fallback",
                    route="document",
                    created_at=utcnow() - timedelta(days=90 if key == "old" else 0),
                    detail={
                        "elapsed_ms": 100,
                        "first_token_ms": 0,
                        "notes": ["敏感提示"],
                        "model": "sk-敏感配置",
                        "retrieval": {"stages": stages},
                        "usage": {"completion_tokens": 0, "sensitive": "敏感用量"},
                    },
                )
            )
    feed = get(site, "/traces?source=rag")
    assert "敏感" not in str(feed)
    (live,) = feed["items"]
    assert live["id"] == "live" and live["ttft_ms"] == 0 and live["input_tokens"] is None
    first, keyword, vector, _, rerank, *_ = live["spans"]
    assert "已改写" in first["detail"] and keyword["ms"] == 9.5 and "0 条" in keyword["detail"]
    assert vector["status"] == "off" and vector["ms"] is None
    assert rerank["status"] == "fallback"
    assert get(site, "/traces?trace_id=foreign")["items"] == []
    assert get(site, "/traces?trace_id=hidden")["items"] == []
    for key in ("old", "answerold", "keyold"):
        assert get(site, "/traces?trace_id=" + key)["items"][0]["id"] == "old"
    assert site.get(P + "/traces?trace_id=old").status_code == 401
    assert (
        site.get(
            P.replace("main", "private") + "/traces?source=rag", headers=merchant()
        ).status_code
        == 403
    )


def test_trace_lookup_by_run_or_turn_and_safe_projection(site):
    from test_store_guide import events

    turn = events(site, "A1001 的容量是多少")[-1]["turn"]
    rid = turn["trace"]["id"]
    with db.SessionLocal.begin() as conn:
        row = conn.get(CustomerTurn, turn["id"])
        row.metrics = {
            **row.metrics,
            "timeline": [
                {
                    "id": "0",
                    "name": "咨询",
                    "status": "ok",
                    "start_ms": 0,
                    "ms": 10,
                    "args": {"token": "敏感参数"},
                },
                {
                    "id": "1",
                    "parent_id": "0",
                    "name": "敏感标题",
                    "detail": "敏感原文",
                    "status": "敏感状态",
                    "ms": 1,
                },
            ],
        }
    for key in (rid, turn["id"]):
        (trace,) = get(site, "/traces?trace_id=" + key)["items"]
        assert trace["id"] == rid and trace["source"] == "agent"
        assert trace["spans"][1]["parent_id"] == "0"
        assert "敏感" not in str(trace)
    assert get(site, "/traces?source=rag")["items"] == []
