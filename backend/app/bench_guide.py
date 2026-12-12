"""Reproduce the small warm retrieval benchmark from docs/evaluation.md on Linux."""

from app.config import settings
from app.guide_eval import CASES, fixtures
from app.guide_recall import retrieve


def main():
    import json
    import math
    import resource
    from concurrent.futures import ThreadPoolExecutor
    from time import perf_counter

    assert settings.local_embedding_dir
    settings.rerank_api_key = settings.embedding_api_key = ""
    p, e, m = fixtures()
    cases = [r for r in CASES if r[0] != "reject"]

    def run(row):
        k, q, target = row
        t = perf_counter()
        r = retrieve(q, p, e, media=m)
        dur = 1000 * (perf_counter() - t)
        assert r["metrics"]["dense"], r["notes"]
        return dur, len(
            set(target) & set(r["excerpt_ids" if k == "policy" else "product_ids"][:3])
        ) / len(target)

    list(map(run, cases))
    for workers in [1, 2]:
        t = perf_counter()
        with ThreadPoolExecutor(workers) as pool:
            rows = list(pool.map(run, cases * 3))
        elapsed = perf_counter() - t
        vals = sorted(x[0] for x in rows)
        print(
            json.dumps(
                {
                    "workers": workers,
                    "n": len(rows),
                    "recall": sum(x[1] for x in rows) / len(rows),
                    "p50": round(vals[math.ceil(0.5 * len(rows)) - 1], 2),
                    "p95": round(vals[math.ceil(0.95 * len(rows)) - 1], 2),
                    "qps": round(len(rows) / elapsed, 2),
                    "maxrss": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                }
            ),
            flush=True,
        )


if __name__ == "__main__":
    main()
