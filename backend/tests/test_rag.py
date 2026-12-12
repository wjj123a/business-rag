"""Offline functional tests. No API keys or external services are used."""

import asyncio
import json
import sys
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import jwt
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import sessionmaker

from app import rag, rag_stream
from app import rag_search as search
from app.config import settings as cfg
from app.db import Base, get_db
from app.models import (
    CitationFact,
    Document,
    DocumentChunk,
    DocumentVersion,
    KnowledgeBase,
    Member,
    QaRun,
    RetrievalHit,
    SheetFact,
    SheetTable,
    Shop,
    StoredFile,
    User,
)
from app.rag_facts import facts_answer


def add(db, cls, **fields):
    row = cls(**fields)
    db.add(row)
    db.flush()
    return row


@pytest.fixture
def store(tmp_path, monkeypatch):
    engine = create_engine("sqlite:///" + str(tmp_path / "rag.db"))
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(rag, "SessionLocal", factory)
    for name, value in {
        "jwt_secret": "x" * 40,
        "api_key": "",
        "es_url": "",
        "embedding_api_key": "",
        "rerank_api_key": "",
        "local_embedding_dir": "",
        "data_dir": tmp_path,
    }.items():
        monkeypatch.setattr(cfg, name, value, raising=False)
    with factory() as db:
        user = add(db, User, username="reader")
        shop = add(db, Shop, name="店铺", code="demo")
        kb = add(db, KnowledgeBase, shop_id=shop.id, name="政策")
        hidden = add(db, KnowledgeBase, shop_id=shop.id, name="内部")
        member = add(db, Member, user_id=user.id, kb_id=kb.id, role="viewer")
        file = add(db, StoredFile, shop_id=shop.id)
        doc = add(db, Document, kb_id=kb.id, title="售后说明")
        private = add(db, Document, kb_id=hidden.id, title="不公开")
        change = datetime(2025, 1, 1)
        old = add(
            db,
            DocumentVersion,
            file_id=file.id,
            document_id=doc.id,
            status="published",
            version_no=1,
            valid_to=change,
        )
        ver = add(
            db,
            DocumentVersion,
            file_id=file.id,
            document_id=doc.id,
            status="published",
            version_no=2,
            valid_from=change,
        )
        other = add(
            db,
            DocumentVersion,
            file_id=file.id,
            document_id=private.id,
            status="published",
            version_no=1,
        )
        for v, text in [
            (old, "旧版退货规则"),
            (ver, "七天无理由退货需要保持吊牌完整，商品编码 A-100。"),
            (other, "内部退货秘密"),
        ]:
            add(db, DocumentChunk, version_id=v.id, content=text, locator="第 1 页")
        db.commit()
        token = jwt.encode(
            {"sub": user.id, "exp": datetime.now(UTC) + timedelta(minutes=30)},
            cfg.jwt_secret,
            algorithm="HS256",
        )

    def dep():
        with factory() as db:
            yield db

    app = FastAPI()
    app.include_router(rag.router)
    app.dependency_overrides[get_db] = dep
    with TestClient(app, headers={"Authorization": "Bearer " + token}) as client:
        yield SimpleNamespace(
            db=factory,
            client=client,
            kb=kb.id,
            hidden=hidden.id,
            ver=ver.id,
            member=member.id,
            ask={
                "kb_id": kb.id,
                "question": "七天无理由退货有哪些条件？",
                "request_key": "r1",
                "token": token,
            },
        )
    engine.dispose()


def ask(s, **overrides):
    with s.client.websocket_connect("/chat") as ws:
        ws.send_json({**s.ask, **overrides})
        events = []
        while True:
            e = ws.receive_json()
            events.append(e)
            if e["type"] in ("ERROR", "DONE", "FALLBACK"):
                return events


def test_scope_time_and_history(store):
    s = store
    assert s.client.post("/search", json={**s.ask, "kb_id": s.hidden}).status_code == 403
    hits = s.client.post("/search", json={**s.ask, "as_of": "2024-12-31T20:00:00Z"}).json()
    assert [h["content"] for h in hits] == ["旧版退货规则"]
    assert s.client.post("/search", json={**s.ask, "question": "A-999 退货"}).json() == []
    unknown = ask(s, question="A-999 退货", request_key="unknown")[-1]
    assert "没有找到足够依据" in unknown["content"] and unknown["citations"] == []
    events = ask(s)
    assert events[-1]["type"] == "FALLBACK" and "吊牌" in events[-1]["content"]
    assert events[-1]["citations"][0]["version_id"] == s.ver
    assert ask(s)[-1] == events[-1]
    path = "/sessions/" + events[0]["session_id"] + "/messages"
    assert len(s.client.get(path).json()) == 2
    with s.db() as db:
        assert db.scalar(select(func.count()).select_from(RetrievalHit)) == 1
        db.get(DocumentVersion, s.ver).status = "withdrawn"
        db.commit()
    assert s.client.get(path).json()[1]["status"] == "hidden"
    with s.db() as db:
        db.get(DocumentVersion, s.ver).status = "deleted"
        db.commit()
    hidden = s.client.get(path).json()[1]
    assert hidden["status"] == "hidden" and hidden["citations"] == []
    assert "吊牌" not in hidden["content"]
    assert all(hit["version_id"] != s.ver for hit in s.client.post("/search", json=s.ask).json())
    with s.db() as db:
        db.delete(db.get(Member, s.member))
        db.commit()
    assert s.client.get(path).status_code == 403
    assert s.client.get("/sessions").json() == []
    assert ask(s)[-1]["type"] == "ERROR"


def test_trace_rewrites_question_without_persisting_or_leaking_text(store):
    body = {**store.ask, "previous_question": "七天无理由退货", "question": "那邮费呢？"}
    assert (
        store.client.post("/search/trace", json={**body, "kb_id": store.hidden}).status_code == 403
    )
    response = store.client.post("/search/trace", json=body)
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    data = response.json()
    stages = data["trace"]["stages"]
    assert "七天无理由退货" in data["query"]
    assert "7天无理由退货" in data["keyword_query"] and "运费" in data["terms"]
    assert data["trace"]["elapsed_ms"] >= 0 and stages["rewrite"]["changed"]
    assert stages["keyword"]["engine"] == "本地 BM25"
    assert (
        stages["keyword"]["count"] == stages["fusion"]["count"] == stages["context"]["count"] == 1
    )
    assert stages["vector"] == stages["rerank"] == {"status": "off"}
    assert data["hits"][0]["in_context"] and data["notes"] == []
    assert store.client.get("/sessions").json() == []
    assert store.client.post("/search", json=store.ask).json() == data["hits"]
    event = ask(store)[-1]
    with store.db() as db:
        run = db.get(QaRun, event["run_id"])
        trace = run.detail["retrieval"]
        assert trace["stages"]["context"]["count"] == 1
        assert store.ask["question"] not in json.dumps(trace, ensure_ascii=False)
        assert "吊牌" not in json.dumps(trace, ensure_ascii=False)
    session = store.client.get("/sessions").json()[0]
    messages = store.client.get(f"/sessions/{session['id']}/messages").json()
    assert messages[1]["run_id"] == event["run_id"] and "run_id" not in messages[0]


def test_dual_recall_rechecks_scope_and_reranks_before_context(store, monkeypatch):
    with store.db() as db:
        original = db.scalar(select(DocumentChunk.id).where(DocumentChunk.version_id == store.ver))
        alien = db.scalar(select(DocumentChunk.id).where(DocumentChunk.content == "内部退货秘密"))
        second = add(db, DocumentChunk, version_id=store.ver, content="补充说明", chunk_no=2)
        db.commit()
    monkeypatch.setattr(cfg, "es_url", "https://es.invalid")
    monkeypatch.setattr(cfg, "local_embedding_dir", "temp")
    monkeypatch.setattr(cfg, "rerank_url", "https://rerank.invalid")
    monkeypatch.setattr(cfg, "rerank_api_key", "test-value")
    monkeypatch.setattr(search, "es_hits", lambda _: [original, alien])
    monkeypatch.setattr(search, "semantic", lambda *args: [original, second.id, alien])

    def rank(_query, hits):
        assert [h["chunk_id"] for h in hits] == [original, second.id]
        return hits[::-1]

    monkeypatch.setattr(search, "rerank", rank)
    data = store.client.post("/search/trace", json=store.ask).json()
    assert [hit["chunk_id"] for hit in data["hits"]] == [second.id, original]
    stages = data["trace"]["stages"]
    assert stages["keyword"]["count"] == 1
    for key in ("vector", "fusion", "rerank", "context"):
        assert stages[key]["status"] == "done" and stages[key]["count"] == 2
        assert stages[key]["ms"] >= 0
    assert alien not in json.dumps(data)


def test_trace_reports_failed_channels_and_empty_scope(store, monkeypatch):
    monkeypatch.setattr(cfg, "rerank_url", "https://rerank.invalid")
    monkeypatch.setattr(cfg, "rerank_api_key", "test-value")
    monkeypatch.setattr(cfg, "es_url", "https://es.invalid")
    monkeypatch.setattr(cfg, "local_embedding_dir", "temp")

    def fail(*args):
        raise httpx.ReadTimeout("private-token")

    for name in ("es_hits", "semantic", "rerank"):
        monkeypatch.setattr(search, name, fail)
    response = store.client.post("/search/trace", json=store.ask)
    assert response.status_code == 200
    assert "private-token" not in response.text and ".invalid" not in response.text
    data = response.json()
    stages = data["trace"]["stages"]
    assert all(stages[k]["status"] == "fallback" for k in ("keyword", "vector", "rerank"))
    assert len(data["notes"]) == 3
    assert stages["context"]["count"] == len(data["hits"]) == 1
    no_match = store.client.post(
        "/search/trace", json={**store.ask, "question": "A-999 退货"}
    ).json()
    assert no_match["trace"]["stages"]["fusion"]["count"] == 0
    assert no_match["trace"]["stages"]["rerank"] == {"status": "skipped"}
    with store.db() as db:
        db.get(DocumentVersion, store.ver).status = "withdrawn"
        db.commit()
    empty = store.client.post("/search/trace", json=store.ask).json()
    assert empty["hits"] == [] and empty["notes"] == []
    assert empty["trace"]["stages"]["keyword"] == {"status": "skipped"}


def test_trace_rechecks_withdrawal_before_return(store, monkeypatch):
    original = rag.search

    def interrupted(db, *args, **kwargs):
        results = original(db, *args, **kwargs)
        db.get(DocumentVersion, store.ver).status = "withdrawn"
        db.commit()
        return results

    monkeypatch.setattr(rag, "search", interrupted)
    response = store.client.post("/search/trace", json=store.ask)
    assert response.status_code == 409 and "吊牌" not in response.text


def test_excel_sum_rank_lineage(store):
    s = store
    with s.db() as db:
        table = add(db, SheetTable, version_id=s.ver, sheet_name="月报", approved=True)
        for i, (amt, unit, sku, role) in enumerate(
            [
                (1, "万元", "A100", "detail"),
                (100, "元", "A100", "detail"),
                (280, "元", "B200", "detail"),
                (10380, "元", "总计", "total"),
            ],
            1,
        ):
            add(
                db,
                SheetFact,
                table_id=table.id,
                cell_addr=f"C{i}",
                metric="销售额",
                region="华东",
                sku=sku,
                period=f"2026-0{min(i, 3)}",
                value=amt,
                unit=unit,
                role=role,
            )
        db.commit()
        rank = facts_answer(db, s.kb, "2026年一季度哪个商品销售额最高")
        assert "1. A100" in rank["content"]
        assert facts_answer(db, s.kb, "华北销售额是多少")["plan"]["operation"] == "clarify"
        for question in (
            "A1001销售额是多少",
            "2026年13月销售额",
            "2026年十三月销售额",
            "2026-13销售额",
            "2026/00销售额",
            "2026年第五季度销售额",
            "华东销售额同比增长多少",
        ):
            assert facts_answer(db, s.kb, question)["plan"]["operation"] == "clarify"
        assert "缺少" in facts_answer(db, s.kb, "A100 第一季度销售额")["content"]
    result = ask(s, question="华东地区2026年第一季度销售额是多少？")[-1]
    assert result["type"] == "DONE"
    assert "10,380 元" in result["content"]
    assert result["citations"][0]["locator"] == "月报!C1、C2、C3"
    with s.db() as db:
        assert db.scalar(select(func.count()).select_from(CitationFact)) == 3


@pytest.mark.parametrize("followup", ["那 2 月呢？", "那二月呢？"])
def test_followups_keep_metric_and_replace_month_and_region(store, followup):
    with store.db() as db:
        table = add(db, SheetTable, version_id=store.ver, sheet_name="月报", approved=True)
        for i, (month, region) in enumerate([(1, "华东"), (2, "华东"), (2, "华南")], 1):
            add(
                db,
                SheetFact,
                table_id=table.id,
                cell_addr=f"C{i}",
                metric="销售额",
                region=region,
                period=f"2026-0{month}",
                value=i * 100,
                unit="元",
                role="detail",
            )
        db.commit()
    first = ask(store, question="2026-01 华东销售额多少？")
    session = first[0]["session_id"]
    assert "100 元" in first[-1]["content"]
    second = ask(store, session_id=session, question=followup, request_key="feb")
    assert "200 元" in second[-1]["content"]
    third = ask(store, session_id=session, question="华南呢？", request_key="south")
    assert "300 元" in third[-1]["content"]
    assert third[-1]["citations"][0]["locator"] == "月报!C3"


def test_chat_stream_and_invalid_reference(store, monkeypatch):
    monkeypatch.setattr(cfg, "api_key", "synthetic")

    async def valid(*args):
        yield "需保留吊牌"
        yield "[1]"

    monkeypatch.setattr(rag, "stream", valid)
    events = ask(store)
    assert [e["type"] for e in events] == ["START", "TOKEN", "TOKEN", "DONE"]

    async def invalid(*args):
        yield "未知[99]"

    monkeypatch.setattr(rag, "stream", invalid)
    final = ask(store, request_key="r2", session_id=events[0]["session_id"])[-1]
    assert final["type"] == "FALLBACK" and "[99]" not in final["content"]


def test_stalled_stream_discards_partial_answer_and_replays_fallback(store, monkeypatch):
    monkeypatch.setattr(cfg, "api_key", "synthetic")
    now = 0
    monkeypatch.setattr(rag_stream, "monotonic", lambda: now)
    closed = []

    async def stalled(*args):
        nonlocal now
        try:
            now = 79.99
            yield "未完成内容[1]"
            # A provider can keep the connection alive without sending any more text.
            await asyncio.sleep(0.6)
        finally:
            closed.append(True)

    monkeypatch.setattr(rag_stream, "_events", stalled)
    events = ask(store)
    assert [e["type"] for e in events] == ["START", "TOKEN", "FALLBACK"]
    final = events[-1]
    assert "未完成内容" not in final["content"]
    assert "吊牌" in final["content"] and final["citations"]
    assert ask(store)[-1] == final
    assert closed == [True]


def test_followups_stop_at_topic_change():
    previous = ["A100 第一季度华东销售额", "B200 的退货条件是什么？", "那运费呢？"]
    query = rag.retrieval_question(previous, "那换货呢？")
    assert "b200" in query and "换货" in query
    assert "a100" not in query and "销售额" not in query


def test_bm25_reuses_title_tokens_and_ranks_matching_chunks(store, monkeypatch):
    calls = []
    original = search.terms

    def counted(text):
        calls.append(text)
        return original(text)

    monkeypatch.setattr(search, "terms", counted)
    with store.db() as db:
        add(db, DocumentChunk, version_id=store.ver, chunk_no=1, content="运费标准")
        add(db, DocumentChunk, version_id=store.ver, chunk_no=2, content="退货")
        versions = {store.ver: "售后说明"}
        ids = search.local_bm25(db, versions, {"退货"}, set())
        assert [db.get(DocumentChunk, cid).chunk_no for cid in ids] == [2, 0]
        assert calls.count("售后说明") == 1


def test_cancel_persists_single_terminal(store, monkeypatch):
    monkeypatch.setattr(cfg, "api_key", "synthetic")

    async def slow(*args):
        yield "正在生成"
        await asyncio.sleep(10)

    monkeypatch.setattr(rag, "stream", slow)
    with store.client.websocket_connect("/chat") as ws:
        ws.send_json(store.ask)
        started = ws.receive_json()
        assert started["type"] == "START"
        assert ws.receive_json()["type"] == "TOKEN"
        ws.send_json({"type": "CANCEL"})
        assert ws.receive_json()["type"] == "ERROR"
    with store.db() as db:
        assert db.scalar(select(QaRun.status)) == "error"
    next_turn = rag.Turn(
        rag.Ask(**{**store.ask, "session_id": started["session_id"], "request_key": "after-cancel"})
    )
    rag.begin(next_turn)
    assert next_turn.history == []


def test_local_cosine_and_profile_switch(store, monkeypatch):
    monkeypatch.setattr(cfg, "local_embedding_dir", "model-one")
    monkeypatch.setattr(cfg, "embedding_dim", 2)
    monkeypatch.setitem(
        sys.modules,
        "app.local_embedding",
        SimpleNamespace(encode=lambda texts: [[0.7, 0.3] for _ in texts]),
    )
    with store.db() as db:
        search.index_version(db, store.ver)
        h = search.search(db, store.kb, "退货")[0]
        assert h["vector_rank"] == h["bm25_rank"] == 1
        assert h["rrf_score"] == pytest.approx(2 / 61)
        # An incomplete index for another document must not suppress good matches.
        original = db.get(DocumentVersion, store.ver)
        damaged = add(
            db,
            DocumentVersion,
            document_id=original.document_id,
            file_id=original.file_id,
            version_no=3,
            status="published",
        )
        search.vector_file(damaged.id).write_text("truncated", encoding="utf-8")
        notes = []
        hit = search.search(db, store.kb, "退货", notes=notes)[0]
        assert hit["vector_rank"] == hit["bm25_rank"] == 1
        assert any("部分" in note for note in notes)
        monkeypatch.setattr(cfg, "local_embedding_dir", "model-two")
        assert search.search(db, store.kb, "退货")[0]["vector_rank"] is None


def test_deepseek_sse_and_key_separation(monkeypatch):
    monkeypatch.setattr(cfg, "api_key", "chat-only")
    monkeypatch.setattr(cfg, "api_base", "https://api.deepseek.com")
    monkeypatch.setattr(cfg, "embedding_api_key", "embedding-only")
    monkeypatch.setattr(cfg, "embedding_api_base", "https://embeddings.invalid/v1")
    monkeypatch.setattr(cfg, "local_embedding_dir", "")
    monkeypatch.setattr(cfg, "embedding_dim", 2)

    def reply(req):
        if req.url.host == "api.deepseek.com":
            assert req.headers["authorization"] == "Bearer chat-only"
            assert json.loads(req.content)["thinking"] == {"type": "disabled"}
            return httpx.Response(
                200, text='data: {"choices":[{"delta":{"content":"正文[1]"}}]}\n\ndata: [DONE]\n\n'
            )
        assert req.headers["authorization"] == "Bearer embedding-only"
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.7, 0.3]}]})

    transport = httpx.MockTransport(reply)
    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=transport, **kw))

    async def run():
        return [s async for s in rag_stream.stream("问题", [], [], {})]

    assert asyncio.run(run()) == ["正文[1]"]
    with httpx.Client(transport=transport) as c:
        assert search.embeddings(c, ["问题"]) == [[0.7, 0.3]]


def test_es_bulk_and_both_queries_are_scoped(store, monkeypatch):
    monkeypatch.setattr(cfg, "es_url", "http://es.invalid:9200")
    monkeypatch.setattr(cfg, "es_index", "test-index")
    monkeypatch.setattr(cfg, "local_embedding_dir", "test-encoder")
    monkeypatch.setattr(cfg, "embedding_dim", 2)
    monkeypatch.setitem(
        sys.modules,
        "app.local_embedding",
        SimpleNamespace(encode=lambda texts: [[0.7, 0.3] for _ in texts]),
    )
    requests = []
    with store.db() as db:
        cid = db.scalar(select(DocumentChunk.id).where(DocumentChunk.version_id == store.ver))
        alien = db.scalar(select(DocumentChunk.id).where(DocumentChunk.content == "内部退货秘密"))

    def es(req):
        assert req.url.host == "es.invalid" and "authorization" not in req.headers
        requests.append(req.url.path)
        if req.method == "HEAD":
            return httpx.Response(404)
        if req.method == "PUT":
            assert json.loads(req.content)["mappings"]["properties"]["vector"]["dims"] == 2
        if req.url.path.endswith("/_bulk"):
            action, source = map(json.loads, req.content.splitlines())
            assert action["index"]["_id"] == cid
            assert source["version_id"] == store.ver and source["vector"] == [0.7, 0.3]
            return httpx.Response(200, json={"errors": False, "items": [{}]})
        if req.url.path.endswith("/_count"):
            return httpx.Response(200, json={"count": 1})
        if req.url.path.endswith("/_search"):
            body = json.loads(req.content)
            filters = body["knn"]["filter"] if "knn" in body else body["query"]["bool"]["filter"]
            assert {"term": {"kb_id": store.kb}} in filters
            assert {"terms": {"version_id": [store.ver]}} in filters
            return httpx.Response(200, json={"hits": {"hits": [{"_id": cid}, {"_id": alien}]}})
        return httpx.Response(200, json={})

    original = httpx.Client
    monkeypatch.setattr(
        httpx, "Client", lambda **kw: original(transport=httpx.MockTransport(es), **kw)
    )
    with store.db() as db:
        search.index_version(db, store.ver)
        hits = search.search(db, store.kb, "退货")
        assert [h["chunk_id"] for h in hits] == [cid]
        assert hits[0]["vector_rank"] == hits[0]["bm25_rank"] == 1
        assert requests.count("/test-index/_search") == 2


def test_partial_stream_never_retries(monkeypatch):
    calls = []

    async def cut(*args):
        calls.append(1)
        yield "片段"
        raise httpx.ReadTimeout("stream interrupted")

    monkeypatch.setattr(rag_stream, "_events", cut)

    async def run():
        got = []
        with pytest.raises(httpx.ReadTimeout):
            async for text in rag_stream.stream("退货", [], [], {}):
                got.append(text)
        assert got == ["片段"]

    asyncio.run(run())
    assert calls == [1]
