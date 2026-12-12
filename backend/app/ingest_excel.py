"""Bounded XLSX extraction. Ambiguities stay unpublished until an editor reviews them."""

import re
from datetime import date, datetime
from decimal import Decimal, InvalidOperation

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter as col

from .ingest_parse import ParsedTable, ParseError, split

MONTHS = ["一", "二", "三", "四", "五", "六", "七", "八", "九", "十", "十一", "十二"]
DIM = re.compile(
    r"^(?:区域|地区|大区|省份?|城市|门店|店铺|平台|渠道|品类|类别|品牌|规格|"
    r"商品(?:名称|编号|编码|型号|ID)?|产品(?:名称|编号|编码|型号|ID)?|"
    r"货号|型号|名称|条码|SKU(?:编码|名称|编号|ID)?|SPU|ID|编号|序号|"
    r"年(?:份|度)?|季(?:度)?|月(?:份|度)?|日期|时间|期间|统计日期|账期|单位|备注)$",
    re.IGNORECASE,
)
METRIC = re.compile(
    r"销售金额|销售额|成交金额|成交额|支付金额|净销售额|退款金额|退款额|退款率|"
    r"退货率|转化率|毛利率|毛利|利润|销售数量|销量|订单量|订单数|退款单数|库存|"
    r"单价|价格|运费|金额|数量|GMV",
    re.IGNORECASE,
)
TOTAL = re.compile(r"小计|总计|合计|汇总|总和|^全部$|^总额$|^total$", re.IGNORECASE)
UNIT = re.compile(r"亿元|万元|千元|元|万件|万单|件|单|台|个|箱|套|笔|双|%")
PERIOD = re.compile(
    r"(?<!\d)(20\d{2})(?:[-./年](1[0-2]|0?[1-9])(?:[-./月](3[01]|[12]\d|0?[1-9]))?)?(?!\d)"
)


def clean(v):
    if isinstance(v, datetime):
        return v.date().isoformat()
    return str(v).replace("\x00", "").strip() if v is not None else ""


def month(text):
    m = re.search(r"(?<!\d)(1[0-2]|0?[1-9])\s*月", text)
    if m:
        return int(m[1])
    m = re.search(r"(十一|十二|[一二三四五六七八九十])月", text)
    return MONTHS.index(m[1]) + 1 if m else None


def period_of(label, dims, title):
    period = next(
        (v for k, v in dims.items() if re.fullmatch(r"月份?|日期|账期|期间|时间|月度", k)),
        "",
    )
    year = next((v for k, v in dims.items() if k in ("年份", "年", "年度")), "")
    if not period and "统计日期" in dims and not month(label) and not PERIOD.search(label):
        period = dims["统计日期"]
    full = PERIOD.search(period or label)
    heading_year = PERIOD.search(year or label) or PERIOD.search(title)
    y = full[1] if full else heading_year[1] if heading_year else ""
    m = int(full[2]) if full and full[2] else month(period or label)
    if not m and period.isdigit() and 1 <= int(period) <= 12:
        m = int(period)
    if m:
        return (
            (y + "-" if y else "") + f"{m:02}" + (f"-{int(full[3]):02}" if full and full[3] else "")
        )
    return period or next((x for x in ("本期", "上期", "同期") if x in label), y)


def number(raw):
    if isinstance(raw, (bool, date)) or raw is None:
        return None
    text = clean(raw).replace(",", "").replace("，", "").replace("￥", "").strip()
    if text.startswith("(") and text.endswith(")"):
        text = "-" + text[1:-1]
    try:
        v = Decimal(text.removesuffix("%"))
        return v if v.is_finite() and v.copy_abs() < Decimal("1e20") else None
    except (InvalidOperation, ValueError):
        return None


def metric_unit(label, title, dim_unit, fmt):
    percent = "%" in fmt or any(w in label for w in ("同比", "环比", "占比", "率", "%"))
    metric = METRIC.search(label) or METRIC.search(title)
    name = metric[0] if metric else re.sub(r"[（(].*?[）)]", "", label).strip()
    if not metric and (month(label) or PERIOD.search(label)):
        name = "数值"
    if "同比" in label and "同比" not in name:
        name += "同比"
    if "环比" in label and "环比" not in name:
        name += "环比"
    direct = re.search(r"(?:[（(【/]|单位\s*[:：]?)\s*(" + UNIT.pattern + ")", label)
    if percent:
        return name, "%"
    if direct or dim_unit:
        return name, direct[1] if direct else dim_unit
    if re.search(r"额|价|利润|运费|GMV|毛利", name, re.IGNORECASE):
        u = re.search(r"亿元|万元|千元|元", title)
        return name, u[0] if u else ""
    if re.search(r"量|数|库存", name):
        u = re.search(r"万件|万单|件|台|个|箱|套|笔|双|单(?!位)", title)
        return name, u[0] if u else ""
    return name or "数值", ""


def workbook(path):
    book = load_workbook(path, read_only=False, data_only=False, keep_links=False)
    cache = load_workbook(path, read_only=False, data_only=True, keep_links=False)
    try:
        budget = 250000
        for ws in book:
            if ws.sheet_state != "visible":
                continue
            budget -= ws.max_row * ws.max_column
            if budget < 0 or ws.max_column > 512:
                raise ParseError("工作簿有效区域过大，请去掉空行列或分表上传。")
            values = cache[ws.title]
            anchors = {}
            for area in ws.merged_cells.ranges:
                for xy in area.cells:
                    anchors[xy] = (area.min_row, area.min_col)

            def origin(r, c, anchors=anchors):
                return anchors.get((r, c), (r, c))

            def value(r, c, origin=origin, values=values, ws=ws):
                pos = origin(r, c)
                return clean(values.cell(*pos).value) or (
                    "待核对公式" if ws.cell(*pos).data_type == "f" else ""
                )

            block = []
            for r in range(1, ws.max_row + 2):
                used = [
                    c
                    for c in range(1, ws.max_column + 1)
                    if ws.cell(*origin(r, c)).value is not None
                ]
                if used:
                    block.append((r, min(used), max(used)))
                elif block:
                    if len(block) >= 2:
                        yield _table(ws, values, origin, value, block)
                    block = []
    finally:
        book.close()
        cache.close()


def _table(ws, cache, origin, value, block):
    top, end = block[0][0], block[-1][0]
    first, last = min(b[1] for b in block), max(b[2] for b in block)
    columns = list(range(first, last + 1))
    title = ""
    h = top
    if (
        len(columns) > 1
        and len(block) > 2
        and len({origin(top, c) for c in columns if value(top, c)}) == 1
    ):
        title = next(value(top, c) for c in columns if value(top, c))
        h += 1
    # A second header row belongs to the same header when the top row spans
    # columns or its labels continue vertically. Do not forward-fill ordinary blanks.
    bottom = h
    while bottom < end - 1:
        continuation = any(
            a.min_row <= bottom and a.max_row > bottom and a.min_row >= h
            for a in ws.merged_cells.ranges
        )
        nested = any(
            a.min_row == bottom
            and a.max_col > a.min_col
            and sum(bool(value(bottom + 1, c)) for c in range(a.min_col, a.max_col + 1)) > 1
            for a in ws.merged_cells.ranges
        )
        if not (continuation or nested):
            break
        bottom += 1
        if bottom - h >= 7:
            raise ParseError(f"{ws.title} 的表头过深，请先整理为较浅层级。")
    issues = set()
    labels = {}
    for c in columns:
        names = []
        for r in range(h, bottom + 1):
            cell = ws.cell(*origin(r, c))
            name = value(r, c)
            if cell.border.diagonalUp or cell.border.diagonalDown:
                parts = [p.strip() for p in re.split(r"[\n/\\]+", name) if p.strip()]
                issues.add("斜线表头“" + " / ".join(parts) + "”需要核对行列含义")
                name = next(
                    (p for p in parts if p in ("地区", "区域", "产品", "商品", "SKU")),
                    parts[0] if parts else "",
                )
            if name and name not in names:
                names.append(name)
        if not names:
            issues.add("部分列缺少表头")
        labels[c] = " / ".join(names) or f"列{col(c)}"
    if len(set(labels.values())) < len(labels):
        issues.add("存在同名列，请确认指标和期间")
    table = ParsedTable(ws.title, f"{col(first)}{top}:{col(last)}{end}", list(labels.values()))
    if title:
        table.headers.insert(0, title)
    for r in range(bottom + 1, end + 1):
        dims, cells = {}, []
        for c, label in labels.items():
            pos = origin(r, c)
            cell = ws.cell(*pos)
            val = cache.cell(*pos).value
            display = value(r, c)
            short = label.split(" / ")[-1]
            key = short if DIM.fullmatch(short) else label
            if DIM.fullmatch(key) or isinstance(val, date):
                if isinstance(val, int) and re.fullmatch(r"0{2,}", cell.number_format):
                    display = display.zfill(len(cell.number_format))
                if display:
                    dims[key] = display
                continue
            # A merged measure is only counted once, at the anchor.
            if pos != (r, c):
                continue
            numeric = number(val)
            expected = METRIC.search(label) or month(label)
            if numeric is None and cell.data_type != "f" and not expected:
                if display:
                    dims[key] = display
                continue
            if not display and not any(value(r, k) for k in columns if k != c):
                continue
            if cell.data_type == "f" and numeric is None:
                issues.add("公式缺少可用的缓存值，请核对原表后补录")
            elif numeric is None:
                issues.add("数值为空或无法解析，请补录")
            if numeric is not None and "%" in cell.number_format and not isinstance(val, str):
                numeric *= 100
            cells.append((cell, label, numeric, val))
        if not cells:
            text = "，".join(f"{k} = {v}" for k, v in dims.items())
            table.rows.extend(
                split(
                    text,
                    f"{ws.title}!{col(first)}{r}:{col(last)}{r}",
                    title,
                    "table_row",
                )
            )
            continue
        region = next(
            (v for k, v in dims.items() if k in ("区域", "地区", "大区", "省", "省份", "城市")),
            "",
        )
        choices = {k.upper(): v for k, v in dims.items()}
        sku = next(
            (
                choices[k]
                for k in (
                    "SKU",
                    "SKU编码",
                    "SKU编号",
                    "SKUID",
                    "货号",
                    "商品编号",
                    "商品编码",
                    "商品ID",
                    "产品编号",
                    "产品编码",
                    "产品ID",
                    "商品",
                    "产品",
                    "商品名称",
                    "产品名称",
                    "型号",
                )
                if k in choices
            ),
            "",
        )
        for cell, label, numeric, raw in cells:
            metric, unit = metric_unit(label, title, dims.get("单位", ""), cell.number_format)
            period = period_of(label, dims, title)
            if metric == "数值":
                issues.add("无法确定列指标，请核对")
            if not unit and METRIC.search(metric):
                issues.add("部分指标缺少单位，请核对")
            if unit == "%" and "%" not in cell.number_format and not clean(raw).endswith("%"):
                issues.add("请按百分数核对比例，5% 的数值应为 5")
            if any(x in label for x in ("同比", "环比", "上期", "本期")):
                issues.add("含相对期间或比率，请核对统计口径")
            role = (
                "total"
                if TOTAL.search(label) or any(TOTAL.search(v) for v in dims.values())
                else "detail"
            )
            table.facts.append(
                {
                    "cell_addr": cell.coordinate,
                    "metric": metric,
                    "region": region,
                    "sku": sku,
                    "period": period,
                    "value": numeric,
                    "unit": unit,
                    "role": role,
                    "raw_value": clean(raw),
                    "formula": clean(cell.value) if cell.data_type == "f" else None,
                    "dimensions": {**dims, "原列": label},
                }
            )
    if not table.facts and not table.rows:
        raise ParseError(f"{ws.title} 中没有可读取的数据行。")
    if not table.facts and issues:
        raise ParseError(f"{ws.title} 是文本表且表头不明确，请补齐或展开表头后重传。")
    table.issue = "；".join(sorted(issues))
    return table
