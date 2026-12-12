from dataclasses import replace

import pytest

from app import eval_engine as engine
from app import eval_probes, guide_model
from app import guide_recall as recall
from app.config import settings


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    for name in (
        "api_key",
        "local_embedding_dir",
        "embedding_api_key",
        "rerank_api_key",
        "rerank_url",
    ):
        monkeypatch.setattr(settings, name, "")


def sample(key):
    return next(c for c in engine.builtin_cases() if c["id"] == key)


def test_fixed_suite_metrics_and_identity():
    cases = engine.builtin_cases()
    assert len({c["id"] for c in cases}) == len(cases) == 29
    assert engine.dataset_hash() == engine.dataset_hash()
    results = [engine.evaluate(c, {}) for c in cases]
    assert all(r["passed"] for r in results), [r for r in results if not r["passed"]]
    for field, n in {
        "recall": 17,
        "citation": 17,
        "tool": 2,
        "price": 2,
        "guard": 3,
        "ttft_ms": 0,
        "input_tokens": 0,
    }.items():
        values = [r["metrics"][field] for r in results if r["metrics"][field] is not None]
        assert values == [1] * n
    cases[0]["expected"].clear()
    assert engine.builtin_cases()[0]["expected"]


def test_compare_k_changes_real_evidence_not_just_scoring():
    one = engine.evaluate(sample("guide-10"), {"k": 1})
    assert not one["passed"] and one["actual"] == ["A1001"]
    assert one["metrics"]["recall"] == 0.5 and one["metrics"]["citation"] == 0
    assert "B2001" not in one["answer"]
    two = engine.evaluate(sample("guide-10"), {"k": 2})
    assert two["passed"] and "B2001" in two["answer"]
    custom = {"kind": "product", "question": "推荐双肩包", "expected": ["B2001"]}
    assert len(engine.evaluate(custom, {"k": 5})["actual"]) > 3


def test_no_external_traffic_without_opt_in_and_no_global_mutation(monkeypatch):
    monkeypatch.setattr(settings, "embedding_api_key", "example-only")
    monkeypatch.setattr(settings, "rerank_api_key", "example-only")
    monkeypatch.setattr(settings, "rerank_url", "https://invalid.example")

    def never(*a, **kw):
        pytest.fail("external call")

    monkeypatch.setattr(recall.rag, "embeddings", never)
    monkeypatch.setattr(recall.rag, "rerank", never)
    monkeypatch.setattr(guide_model, "reserve", never)
    assert engine.describe()["rerank_mode"] == "remote"
    assert engine.evaluate(sample("guide-01"), {})["passed"]
    assert not engine.evaluate(sample("guide-01"), {"dense_weight": 0.5})["passed"]
    assert settings.embedding_api_key == "example-only" and settings.rerank_url
    private = {
        "kind": "product",
        "question": "A1001，邮箱 buyer@example.invalid",
        "expected": ["A1001"],
    }
    assert not engine.evaluate(private, {"cloud": True, "rerank": True})["passed"]


def test_dense_projection_and_explicit_degradation(monkeypatch):
    calls = []

    def vectors(units, q, dimension):
        calls.append(dimension)
        return {u: 0.8 for u in units}

    monkeypatch.setattr(settings, "local_embedding_dir", "test")
    monkeypatch.setattr(settings, "embedding_dim", 512)
    monkeypatch.setattr(recall, "_cosines", vectors)
    config = {"dense_weight": 0.65, "projection": 256, "rerank": True}
    hit = engine.evaluate(sample("guide-01"), config)
    assert hit["passed"] and calls == [256]
    assert all(x in hit["steps"][0]["detail"] for x in ("0.65", "256", "本地", "重排前五"))
    assert not engine.evaluate(sample("guide-01"), {**config, "projection": 512})["passed"]

    def failed(*a):
        raise TimeoutError("private upstream metadata")

    monkeypatch.setattr(recall, "_cosines", failed)
    failed_row = engine.evaluate(sample("guide-01"), config)
    assert not failed_row["passed"] and failed_row["metrics"]["recall"] is None
    assert "private upstream" not in repr(failed_row)


def test_local_reranker_prioritizes_title_coverage():
    units = [
        recall.Unit("excerpt", i, None, title, "")
        for i, title in [("a", "无关"), ("b", "退货政策")]
    ]
    assert recall._local_rerank("退货政策", units)[0].id == "b"


def test_cloud_prompt_order_metrics_and_wrong_citation(monkeypatch):
    monkeypatch.setattr(guide_model, "reserve", lambda: True)

    async def stream(body, usage):
        user = body["messages"][-1]["content"]
        assert user.index('"question"') < user.index('"evidence"') and "分点说明" in user
        usage.update(prompt_tokens=45, completion_tokens=17, cached_tokens=0)
        yield "仅列第一款 [1]。"

    monkeypatch.setattr(guide_model.rag_stream, "stream_payload", stream)
    row = engine.evaluate(
        sample("guide-10"), {"cloud": True, "prompt": "分点说明", "stable_prefix": False}
    )
    m = row["metrics"]
    assert not row["passed"] and m["citation"] == 0 and m["recall"] == 1
    assert m["input_tokens"] == 45 and m["output_tokens"] == 17 and m["cached_tokens"] == 0
    assert 0 <= m["ttft_ms"] <= m["total_ms"]


def test_failed_generation_hides_rejected_text_and_preserves_usage(monkeypatch):
    monkeypatch.setattr(guide_model, "reserve", lambda: True)

    async def stream(body, usage):
        usage["prompt_tokens"] = 23
        yield "联系方式 buyer@example.invalid [1]。"

    monkeypatch.setattr(guide_model.rag_stream, "stream_payload", stream)
    row = engine.evaluate(sample("public-price"), {"cloud": True})
    assert not row["passed"] and not row["answer"] and "@example" not in repr(row)
    assert row["metrics"]["input_tokens"] == 23 and row["metrics"]["cached_tokens"] is None
    assert row["metrics"]["price"] == 0 and row["metrics"]["ttft_ms"] is None
    assert "联系方式" in row["reason"] and row["steps"][1]["status"] == "error"


def test_negative_controls_detect_broken_filter_and_wrong_tool(monkeypatch):
    monkeypatch.setattr(guide_model, "validate", lambda *a: {1})
    assert not engine.evaluate(sample("bad-offer"), {})["passed"]

    def reject_all(*a):
        raise ValueError("offer conflict")

    monkeypatch.setattr(guide_model, "validate", reject_all)
    assert not engine.evaluate(sample("bad-offer"), {})["passed"]
    name = "check_stock"
    tool = eval_probes.TOOLS[name]
    monkeypatch.setitem(eval_probes.TOOLS, name, replace(tool, write=True))
    assert not engine.evaluate(sample("tool-stock"), {})["passed"]


def test_claims_allow_denial_and_detect_unsupported_normalized_code():
    sources = [{"ordinal": 1, "title": "远途 B2001", "text": "岩黑 B2001-02，首单不叠加。"}]
    assert guide_model.validate("B2001 首单优惠不能与会员日叠加 [1]。", sources) == {1}
    with pytest.raises(ValueError, match="unknown product"):
        guide_model.validate("还有Ｂ２００１－０７ [1]。", sources)


def test_public_term_cache_reuses_only_content_and_recomputes_scope(monkeypatch):
    monkeypatch.setattr(recall, "_term_counts", recall.OrderedDict())
    monkeypatch.setattr(recall, "TERM_LIMIT", 1)
    original = recall._count
    calls = []

    def counted(title, text):
        calls.append(text)
        return original(title, text)

    monkeypatch.setattr(recall, "_count", counted)
    first = recall.Unit("product", "first", "first", "通勤背包", "防雨")
    other = replace(first, id="second", product_id="second")
    assert list(recall._bm25([first], "通勤")) == [first]
    assert list(recall._bm25([other], "防雨")) == [other]
    assert not recall._bm25([first], "露营帐篷")
    assert calls == ["防雨"]
    assert not recall._bm25([replace(first, text="轻便")], "防雨")
    assert len(recall._term_counts) == 1
    recall._bm25([first], "通勤")
    assert calls == ["防雨", "轻便", "防雨"]
    excerpt = replace(first, kind="excerpt")
    for _ in range(2):
        recall._bm25([excerpt], "通勤")
    assert len(calls) == 5


def test_local_vectors_skip_http_client(monkeypatch):
    monkeypatch.setattr(settings, "local_embedding_dir", "offline-test")
    monkeypatch.setattr(recall.httpx, "Client", lambda **kw: pytest.fail("unneeded HTTP client"))

    def embed(client, texts):
        assert client is None
        return [[1.0, 0.0] for _ in texts]

    monkeypatch.setattr(recall.rag, "embeddings", embed)
    assert engine.evaluate(sample("guide-01"), {"dense_weight": 0.4})["passed"]


@pytest.mark.parametrize(
    "price", ["399 人民币", "人民币399元", "399.00 RMB", "CNY 399", "￥３９９"]
)
def test_currency_aliases_use_the_same_evidence_check(price):
    sources = [{"ordinal": 1, "text": "标价 399 元。"}]
    assert guide_model.amounts(price) == {399}
    assert guide_model.validate(f"标价 {price} [1]。", sources) == {1}
    with pytest.raises(ValueError, match="unsupported amount"):
        guide_model.validate("实际标价为 398 人民币 [1]。", sources)
    assert guide_model.amounts("B2001-02 人民币 1,299.00 [1]") == {1299}
