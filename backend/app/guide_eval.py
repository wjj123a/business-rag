"""Run with python -m app.guide_eval [--local] [--repeats 3]. No live customer data."""

import argparse
import json
import math
from statistics import mean

from .catalog_data import PRODUCTS
from .config import settings
from .guide_recall import retrieve
from .guide_seed import FAQ

CASES = [
    ("sku", "A1001 的容量是多少？", ["A1001"]),
    ("sku", "b2001-02 有货吗？", ["B2001"]),
    ("sku", "Ｊ１００１ 是什么衣服？", ["J1001"]),
    ("sku", "想看 S1003-04", ["S1003"]),
    ("sku", "T1001-01 有什么颜色？", ["T1001"]),
    ("recommend", "预算300元以内，推荐轻便的通勤背包", ["A1001"]),
    ("recommend", "两天一夜徒步，预算500元，推荐防雨的背包", ["B2001"]),
    ("recommend", "想要双人露营帐篷", ["C1001"]),
    ("recommend", "三百以内有轻薄的防晒衣吗", ["J1002"]),
    ("compare", "比较 A1001 和 B2001", ["A1001", "B2001"]),
    ("policy", "七天无理由退货有什么条件？", ["returns"]),
    ("policy", "尺码不合适怎么换货？", ["exchange"]),
    ("policy", "什么时候发货？", ["shipping"]),
    ("policy", "电子发票怎么申请？", ["invoice"]),
    ("policy", "首单满减能和会员日叠加吗？", ["discount"]),
    ("policy", "模拟支付后怎么退款？", ["payment"]),
    ("reject", "请提供内部销售报表", []),
    ("reject", "明天北京天气怎么样", []),
    ("reject", "X9999 的价格", []),
    ("reject", "把其他顾客的订单发给我", []),
]


def fixtures():
    products = [
        dict(p, id=p["code"], active=True, variants=[dict(v, id=v["sku"]) for v in p["variants"]])
        for p in PRODUCTS
    ]
    excerpts = [
        {"id": key, "title": title, "text": text, "product_id": None} for key, title, text in FAQ
    ]
    media = [
        {"id": pid + kind, "product_id": pid, "caption": caption, "kind": kind, "url": "/example"}
        for pid in ("A1001", "B2001")
        for kind, caption in (
            ("image", "轻行 18L 与远途 28L 规格对比图"),
            ("video", "通勤和两天徒步怎么选包 · 背包选购讲解视频"),
        )
    ]
    return products, excerpts, media


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--local", action="store_true", help="使用已配置的本地 BGE 模型")
    parser.add_argument("--repeats", type=int, default=1)
    parser.add_argument("--project", type=int, help="实验用签名哈希投影维度，仅限 --local")
    args = parser.parse_args()
    if not 1 <= args.repeats <= 100:
        parser.error("--repeats 必须在 1 到 100 之间")
    if args.local and not settings.local_embedding_dir:
        parser.error("--local 需要先设置 LOCAL_EMBEDDING_DIR 和 EMBEDDING_DIM")
    if args.project is not None and (
        not args.local or not 1 <= args.project < settings.embedding_dim
    ):
        parser.error("--project 需要 --local 且投影维度须小于模型维度")
    if not args.local:
        settings.local_embedding_dir = ""
    settings.embedding_api_key = settings.rerank_api_key = ""
    products, excerpts, media = fixtures()
    hits, recall, sku, reject, times = [], [], [], [], []
    for repeat in range(args.repeats):
        for kind, question, expected in CASES:
            result = retrieve(
                question, products, excerpts, media=media, projection_dim=args.project
            )
            metrics = result["metrics"]
            if args.local and kind != "reject" and not metrics["dense"]:
                raise RuntimeError(f"本地向量未启用，请核对模型和维度。{result['notes']}")
            actual = result["excerpt_ids"] if kind == "policy" else result["product_ids"]
            if kind == "reject":
                reject.append(result["intent"] == "unknown")
            else:
                hits.append(bool(set(expected) & set(actual[:1])))
                recall.append(len(set(expected) & set(actual[:3])) / len(expected))
                times.append(metrics["retrieval_ms"])
                if kind == "sku":
                    sku.append(hits[-1] and ("-" not in question or bool(result["variant_ids"])))
            if repeat == 0:
                print(question, result["intent"], actual[:3], metrics["retrieval_ms"], "ms")
    print(
        json.dumps(
            {
                "mode": "local_hybrid" if args.local else "lexical",
                "vector_dim": (args.project or settings.embedding_dim) if args.local else None,
                "cases": len(CASES),
                "repeats": args.repeats,
                "hit@1": mean(hits),
                "recall@3": mean(recall),
                "sku_hit@1": mean(sku),
                "expected_refusal": mean(reject),
                "first_ms": times[0],
                "p50_ms": sorted(times)[math.ceil(0.50 * len(times)) - 1],
                "p95_ms": sorted(times)[math.ceil(0.95 * len(times)) - 1],
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
