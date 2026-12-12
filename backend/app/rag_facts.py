"""A narrow, auditable spreadsheet query vocabulary. No model-generated SQL."""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import select

from .models import SheetFact as Fact
from .models import SheetTable as Table
from .rag_search import norm, visible_versions

REGIONS = [
    "华东",
    "华南",
    "华北",
    "西南",
    "西北",
    "东北",
    "华中",
    "北京",
    "上海",
    "天津",
    "重庆",
    "广东",
    "浙江",
    "四川",
    "江苏",
    "福建",
    "安徽",
    "山东",
    "湖北",
    "湖南",
    "河南",
    "河北",
    "江西",
    "广西",
    "陕西",
    "山西",
    "云南",
    "贵州",
    "甘肃",
    "海南",
    "青海",
    "辽宁",
    "吉林",
    "黑龙江",
    "新疆",
    "西藏",
    "宁夏",
    "内蒙古",
    "香港",
    "澳门",
    "台湾",
]
METRICS = {
    "销售额": ["销售额", "销售金额", "卖了多少钱"],
    "销量": ["销量", "销售数量", "售出件数", "卖了多少件"],
    "退款金额": ["退款金额", "退款额", "退货金额"],
    "订单量": ["订单量", "订单数", "订单数量"],
    "退款率": ["退款率"],
    "退货率": ["退货率"],
    "支付金额": ["支付金额"],
}
MONEY = {
    "元": Decimal(1),
    "万元": Decimal(10000),
    "千元": Decimal(1000),
    "亿元": Decimal(100000000),
}
NUMERIC_MONTH = re.compile(r"(?<![a-z0-9])(20\d{2})[-/](\d+)(?![a-z0-9]|[-/]\d)")
MONTH_OR_QUARTER = r"第?\s*[一二三四1234]\s*季度|q[1-4](?!\d)|\d{1,2}\s*月|上月|上个月|本月|这个月"
MONTH_NAMES = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"]
MONTH_NUMBERS = {name: str(i) for i, name in enumerate(MONTH_NAMES, 1)}
CHINESE_MONTH = re.compile(r"([零一二三四五六七八九十]+)\s*月")


def normalize_months(text):
    return CHINESE_MONTH.sub(lambda m: MONTH_NUMBERS.get(m[1], m[1]) + "月", norm(text))


def period_filter(q):
    years = set(re.findall(r"(?<!\d)(20\d\d)(?!\d)", q))
    months = {int(m) for m in re.findall(r"(?<!\d)(1[0-2]|0?[1-9])\s*月", q)}
    months.update(int(m) for m in re.findall(r"20\d{2}[-/](1[0-2]|0?[1-9])(?!\d)", q))
    quarters = re.findall(r"第?\s*([一二三四1234])\s*季度|q([1234])(?!\d)", q)
    for cn, en in quarters:
        quarter = int(en or cn.translate(str.maketrans("一二三四", "1234")))
        months.update(range(quarter * 3 - 2, quarter * 3 + 1))
    now = datetime.now(timezone(timedelta(hours=8)))
    if "上月" in q or "上个月" in q:
        last = now.replace(day=1) - timedelta(days=1)
        years.add(str(last.year))
        months.add(last.month)
    if "本月" in q or "这个月" in q:
        years.add(str(now.year))
        months.add(now.month)
    if "去年" in q:
        years.add(str(now.year - 1))
    if "今年" in q:
        years.add(str(now.year))
    return years, months


def period_parts(value):
    s = norm(value or "").strip()
    year = re.match(r"(20\d\d)", s)
    month = re.match(r"(?:20\d\d[-/年.])?(1[0-2]|0?[1-9])(?:月|[-/.]|$)", s)
    return (year[1] if year else None, int(month[1]) if month else None)


def number(n):
    s = format(n, ",f")
    return s.rstrip("0").rstrip(".") if "." in s else s


def clarify(text):
    return {"content": text, "citations": [], "plan": {"operation": "clarify"}}


def followup_question(previous, question):
    """Carry over omitted dimensions, replacing the ones explicitly changed."""
    # Separate the year and month so changing one keeps the other, including 2026-01.
    prior = NUMERIC_MONTH.sub(r"\1年\2月", normalize_months(previous))
    current = NUMERIC_MONTH.sub(r"\1年\2月", normalize_months(question))
    if any(region in current for region in REGIONS):
        for region in REGIONS:
            prior = prior.replace(region, " ")
    if re.search(r"20\d{2}|今年|去年|上月|上个月|本月|这个月", current):
        prior = re.sub(r"20\d{2}\s*年?|今年|去年", " ", prior)
    if re.search(MONTH_OR_QUARTER, current):
        prior = re.sub(MONTH_OR_QUARTER, " ", prior)
    sku_pattern = r"[a-z]+[-_]?\d[a-z0-9_-]*"
    if any(not re.fullmatch("q[1-4]", v) for v in re.findall(sku_pattern, current)):
        prior = re.sub(sku_pattern, lambda m: m[0] if re.fullmatch("q[1-4]", m[0]) else " ", prior)
    if any(alias in current for names in METRICS.values() for alias in names):
        for alias in sorted(
            {a for names in METRICS.values() for a in names}, key=len, reverse=True
        ):
            prior = prior.replace(alias, " ")
    return prior + " " + question


def facts_answer(db, kb_id, question, as_of=None):
    q = normalize_months(question)
    if re.search(r"定义|含义|如何计算|怎么算|什么是|口径是什么", q):
        return None
    versions = visible_versions(db, kb_id, as_of)
    if not versions:
        return None
    allowed = select(Table.id).where(Table.version_id.in_(versions), Table.approved.is_(True))
    base = (Fact.table_id.in_(allowed), Fact.role == "detail")
    metrics = set(db.scalars(select(Fact.metric).where(*base).distinct()))
    if not metrics:
        return None
    matched = {m for m in metrics if m and norm(m) in q}
    for names in METRICS.values():
        if any(alias in q for alias in names):
            matched.update(metrics.intersection(names))
    matched = {m for m in matched if not any(m in longer and m != longer for longer in matched)}
    if not matched:
        if any(x in q for names in METRICS.values() for x in names) and re.search(
            "多少|合计|最高|最低|排名", q
        ):
            return clarify("可用报表未找到对应指标。请检查指标名称、报表版本和复核状态。")
        return None
    if len(matched) > 1 or re.search(
        r"同比|环比|增长|趋势|占比|对比|相比|平均|中位|最近|上季度|本季度|半年|昨天|今天|上周|本周|每日|每月|各月|按月|退货规则|\d+日|\d+号|\d{4}[-/]\d{1,2}[-/]\d|\d\s*(?:月)?\s*[至到~]\s*\d|\d\s*-\s*\d{1,2}月",
        q,
    ):
        return clarify(
            "当前报表支持单个指标按年、季度或月份查询、求和和排名。请分别指定指标与期间。"
        )
    metric = next(iter(matched))
    months_requested = re.findall(r"(\d+)\s*月", q)
    months_requested.extend(match[2] for match in NUMERIC_MONTH.finditer(q))
    if CHINESE_MONTH.search(q) or any(
        not re.fullmatch(r"0?[1-9]|1[0-2]", m) for m in months_requested
    ):
        return clarify("请提供 1 到 12 之间的有效月份。")
    if any(
        not re.fullmatch(r"[一二三四1234]", quarter)
        for quarter in re.findall(
            r"([一二三四五六七八九十零\d]+)\s*季度", re.sub(r"20\d\d", " ", q)
        )
    ):
        return clarify("请提供第一至第四季度之间的有效季度。")
    years, months = period_filter(q)
    if len(years) > 1:
        return clarify("请每次查询一个年份，避免把不同年份的同月合并。")
    scope = (*base, Fact.metric == metric)
    dimensions = {}
    for key, field in [("region", Fact.region), ("sku", Fact.sku)]:
        options = db.scalars(select(field).where(*scope).distinct())
        found = {
            v
            for v in options
            if v
            and norm(v) in q
            and (
                not norm(v).isascii()
                or re.search(r"(?<![a-z0-9])" + re.escape(norm(v)) + r"(?![a-z0-9])", q)
            )
        }
        found = {v for v in found if not any(norm(v) in norm(w) and v != w for w in found)}
        dimensions[key] = found
    regions, skus = dimensions["region"], dimensions["sku"]
    if any(r in q and not any(r in name for name in regions) for r in REGIONS):
        return clarify("该地区没有可核对的明细。请检查报表中的地区名称。")
    codes = set(re.findall(r"(?<![a-z0-9])[a-z]+[-_]?\d[\w-]*", q, re.ASCII))
    if any(not re.fullmatch("q[1-4]", c) and not any(c in norm(v) for v in skus) for c in codes):
        return clarify("报表中没有找到指定商品编码。请核对 SKU。")
    query = select(Fact, Table).join(Table, Fact.table_id == Table.id).where(*scope)
    if regions:
        query = query.where(Fact.region.in_(regions))
    if skus:
        query = query.where(Fact.sku.in_(skus))
    rows = []
    for fact, table in db.execute(query.order_by(Table.id, Fact.cell_addr)):
        y, m = period_parts(fact.period)
        if years and y not in years or months and m not in months:
            continue
        rows.append((fact, table, y, m))
    if not rows:
        return clarify(
            "没有符合这些条件的已复核明细。请核对地区、商品和报表期间。缺少的数值不会按零处理。"
        )
    if len({y for _, _, y, _ in rows}) > 1:
        return clarify("结果跨越多个年份，请指定一个年份。")
    if len({bool(m) for _, _, _, m in rows}) > 1:
        return clarify("结果包含不同时间粒度。请限定月份或季度，避免重复汇总。")
    if len({t.id for _, t, _, _ in rows}) > 1:
        return clarify("有多张表符合条件，无法确认能否相加。请缩小期间或知识库范围，避免重复计算。")
    if any(f.value is None for f, _, _, _ in rows):
        return clarify("相关明细中存在空值，请复核表格后再计算。")
    units = {f.unit or "" for f, _, _, _ in rows}
    if len(units) > 1 and not units.issubset(MONEY):
        return clarify("匹配到不同单位，无法安全汇总。请先统一报表中的计量单位。")
    unit = next(iter(units)) if len(units) == 1 else "元"
    ranking = bool(
        re.search(
            "排名|排行|最高|最低|最多|最少|第一名|top|前[一二三四五六七八九十0-9]|按.{1,4}分别|哪个|哪款|各商品|各地区",
            q,
        )
    )
    group = (
        "region"
        if re.search(r"哪个地区|哪个区域|地区排名|区域排名|按地区|各地区|各区域", q)
        else "sku"
    )
    ascending = bool(re.search("最低|最少|从低到高", q))
    amounts = defaultdict(Decimal)
    seen = set()
    for f, _, _, _ in rows:
        label = getattr(f, group) if ranking else "合计"
        if not label:
            return clarify("报表缺少排名所需的商品或地区字段。")
        ident = (f.region, f.sku, f.period, str(sorted((f.dimensions or {}).items())))
        if ident in seen:
            return clarify("存在相同维度和期间的重复记录，请复核数据粒度后再汇总。")
        seen.add(ident)
        if label in amounts and (
            unit in {"%", "％"} or re.search("率|均|单价|库存|余额|人数", metric)
        ):
            return clarify("该指标不能直接累加。请限定到单个数据项，或提供计算所需的基础指标。")
        amounts[label] += f.value * (MONEY[f.unit] if len(units) > 1 else 1)
    expected_months = set(months)
    if years and not months and all(m for _, _, _, m in rows):
        expected_months = set(range(1, 13))
    missing = sorted(expected_months - {m for _, _, _, m in rows})
    region_label = "、".join(sorted(regions)) or "全部地区"
    sku_label = "、".join(sorted(skus)) or "全部商品"
    periods = sorted({f.period for f, _, _, _ in rows if f.period})
    span = (
        "、".join(periods)
        if len(periods) <= 6
        else f"{periods[0]} 至 {periods[-1]}（有记录的 {len(periods)} 个期间）"
    )
    summary = f"{region_label} · {sku_label} · {span or '表内未标注期间'}"
    if ranking:
        ordered = sorted(amounts.items(), key=lambda x: x[1], reverse=not ascending)
        top = re.search(r"(?:top|前)\s*([一二三四五六七八九十]|\d+)", q)
        limit = (
            (int(top[1]) if top[1].isdigit() else "一二三四五六七八九十".index(top[1]) + 1)
            if top
            else 10
        )
        body = f"{metric}按{'地区' if group == 'region' else '商品'}{'升' if ascending else '降'}序排列 [1]\n\n"
        body += "\n".join(
            f"{i}. {key}　{number(value)} {unit}"
            for i, (key, value) in enumerate(ordered[: min(100, limit)], 1)
        )
    else:
        body = f"已记录的{metric}{'合计' if len(rows) > 1 else '为'} **{number(amounts['合计'])} {unit}**。[1]"
    if missing:
        body += (
            "\n\n注意，缺少 "
            + "、".join(f"{m} 月" for m in missing)
            + " 的明细。以上仅覆盖已有记录。"
        )
    elif expected_months:
        by_item = defaultdict(set)
        for f, _, _, m in rows:
            by_item[(f.region, f.sku)].add(m)
        if any(not expected_months.issubset(periods) for periods in by_item.values()):
            body += "\n\n部分商品或地区未覆盖全部月份。只统计已有记录，缺失月份未按零处理。"
    body += f"\n\n{summary}。按 {len(rows)} 条明细计算，排除小计与合计。"
    table = rows[0][1]
    cells = "、".join(f.cell_addr for f, _, _, _ in rows[:32])
    if len(rows) > 32:
        cells += f" 等 {len(rows)} 格"
    excerpt = "；".join(
        f"{f.cell_addr} {f.period} {f.region} {f.sku} {metric} {number(f.value)}{f.unit or ''}"
        for f, _, _, _ in rows[:12]
    )
    citation = {
        "ordinal": 1,
        "title": versions[table.version_id],
        "version_id": table.version_id,
        "locator": table.sheet_name + "!" + cells,
        "excerpt": excerpt,
        "table_id": table.id,
        "fact_ids": [f.id for f, _, _, _ in rows],
    }
    return {
        "content": body,
        "citations": [citation],
        "plan": {
            "operation": "rank" if ranking else "sum",
            "group": group if ranking else None,
            "metric": metric,
            "unit": unit,
            "regions": sorted(regions),
            "skus": sorted(skus),
            "years": sorted(years),
            "months": sorted(months),
            "missing": missing,
            "count": len(rows),
        },
    }
