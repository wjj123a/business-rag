"""Metric denominators are part of the result. Never infer missing provider usage."""

from decimal import Decimal
from math import ceil
from statistics import mean

RATIOS = ("recall", "price", "citation", "tool", "guard")
TIMES = ("ttft_ms", "total_ms")
SUMS = ("input_tokens", "output_tokens", "cached_tokens", "cost")


def estimate(m, rates):
    incoming, outgoing, cached = (m.get(k) for k in SUMS[:3])
    if any(v is None or v < 0 for v in (incoming, outgoing)):
        return None
    if cached is None:
        # Unknown cache split is immaterial only for a single explicitly equal tariff.
        if incoming and (rates.get("cached") is None or rates.get("cached") != rates.get("input")):
            return None
        cached = 0
    if not 0 <= cached <= incoming:
        return None
    value = Decimal(0)
    for key, n in (("input", incoming - cached), ("cached", cached), ("output", outgoing)):
        if n:
            if rates.get(key) is None:
                return None
            value += Decimal(str(rates[key])) * n
    return float(value / 1000000)


def measured(m, rates):
    return {**{k: m.get(k) for k in (*RATIOS, *TIMES, *SUMS)}, "cost": estimate(m, rates)}


def summary(rows):
    rows = list(rows)
    auto = [r["passed"] for r in rows if r.get("passed") is not None]
    reviewed = [r["review"] == "pass" for r in rows if r.get("review")]
    s = {
        "n": len(rows),
        "pass_rate": mean(auto) if auto else None,
        "reviewed": len(reviewed),
        "human_pass_rate": mean(reviewed) if reviewed else None,
        "counts": {"pass_rate": len(auto)},
    }
    # A partial match is a hit, even when Recall@K is below 1 on a comparison question.
    hits = [r["recall"] > 0 for r in rows if r.get("recall") is not None]
    s.update(hit_rate=mean(hits) if hits else None)
    s["counts"]["hit_rate"] = len(hits)
    for k in (*RATIOS, *TIMES, *SUMS):
        vals = sorted(r[k] for r in rows if r.get(k) is not None)
        s["counts"][k] = len(vals)
        if k in TIMES:
            for q in (50, 95):
                s[k[:-3] + f"_p{q}"] = vals[ceil(len(vals) * q / 100) - 1] if vals else None
        else:
            s[k] = (mean(vals) if k in RATIOS else sum(vals)) if vals else None
    paired = [
        r
        for r in rows
        if r.get("input_tokens")
        and r.get("cached_tokens") is not None
        and 0 <= r["cached_tokens"] <= r["input_tokens"]
    ]
    s["counts"]["cache_share"] = len(paired)
    s["cache_share"] = (
        sum(r["cached_tokens"] for r in paired) / sum(r["input_tokens"] for r in paired)
        if paired
        else None
    )
    return s


def trace_summary(items):
    s = summary(items)
    known = [r for r in items if r.get("tool_total") is not None and r.get("tool_ok") is not None]
    n = sum(r["tool_total"] for r in known)
    s["counts"]["tool"] = n
    s["tool"] = sum(r["tool_ok"] for r in known) / n if n else None
    return s
