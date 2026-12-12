"""Bounded source excerpts, addressed only by stored chunk locations."""

import re
from threading import BoundedSemaphore
from zipfile import ZipFile

from .ingest_parse import ParseError, original_text

# Expanding an Office file can be memory intensive, particularly on the one-host demo.
available = BoundedSemaphore(1)


def excerpt(path, ext, locator, table):
    if not locator:
        return {"type": "document"}
    if ext == ".pdf":
        match = re.fullmatch(r"第\s*(\d+)\s*页(?:（OCR）)?", locator)
        if not match:
            return {"type": "document"}
        from .ingest_pdf import render_page

        return render_page(path, int(match[1]))
    if ext in (".docx", ".xlsx"):
        with ZipFile(path) as archive:
            if sum(f.file_size for f in archive.infolist()) > 24 * 1024**2:
                raise ParseError("此 Office 文件展开后较大，请下载原件对照切片。")
    if ext == ".xlsx" and table:
        return sheet_window(path, locator, table)
    if ext == ".docx":
        return word_window(path, locator)
    if ext in (".md", ".txt"):
        match = re.fullmatch(r"第 (\d+)(?:–(\d+))? 行", locator)
        if match:
            if path.stat().st_size > 8 * 1024**2:
                raise ParseError("此文本较大，请下载原件对照行号。")
            return lines_window(
                original_text(path).splitlines(), int(match[1]), int(match[2] or match[1])
            )
    return {"type": "document"}


def word_window(path, locator):
    from docx import Document

    doc = Document(path)
    if match := re.fullmatch(r"第 (\d+) 段", locator):
        n = int(match[1])
        return lines_window(doc.paragraphs, n, n, read=lambda p: p.text)
    if match := re.fullmatch(r"表 (\d+) 第 (\d+) 行", locator):
        i, n = map(int, match.groups())
        if 1 <= i <= len(doc.tables):
            rows = doc.tables[i - 1].rows
            return lines_window(rows, n, n, read=lambda row: " ｜ ".join(c.text for c in row.cells))
    return {"type": "document"}


def lines_window(lines, start, end, read=str):
    if not 1 <= start <= end <= len(lines):
        return {"type": "document"}
    rows = []
    last = min(len(lines), end + 2, start + 40)
    truncated = end > last
    for n in range(max(1, start - 2), last + 1):
        text = read(lines[n - 1])
        rows.append({"n": n, "value": text[:2400], "hit": start <= n <= end})
        truncated |= len(text) > 2400
    return {"type": "lines", "rows": rows, "truncated": truncated}


def sheet_window(path, locator, table):
    from openpyxl import load_workbook
    from openpyxl.utils import get_column_letter, range_boundaries

    from .ingest_excel import clean

    info = {
        "type": "sheet",
        "sheet": table.sheet_name,
        "area": table.range_addr,
        "headers": [h[:300] for h in table.headers[:40]],
        "issue": (table.issue or "")[:600],
        "approved": table.approved,
    }
    name, sep, address = locator.rpartition("!")
    if not sep or name != table.sheet_name:
        return info
    first, top, last, end = range_boundaries(table.range_addr)
    x, y, x2, y2 = range_boundaries(address)
    if not (first <= x <= x2 <= last and top <= y <= y2 <= end):
        return info
    # Show the first columns (often dimensions), header rows and the selected cell's neighbours.
    left = min(max(first + 2, x - 1), last - 5)
    cols = sorted(
        set(range(first, min(last + 1, first + 2)))
        | set(range(max(first, left), min(last + 1, left + 6)))
    )
    rows = sorted(
        set(range(top, min(end + 1, top + 4))) | set(range(max(top, y - 2), min(end + 1, y + 4)))
    )
    with path.open("rb") as stream:
        book = load_workbook(stream, data_only=False, keep_links=False)
        try:
            ws = book[name]
            merged = {}
            for area in ws.merged_cells.ranges:
                for r in rows:
                    if area.min_row <= r <= area.max_row:
                        for c in cols:
                            if area.min_col <= c <= area.max_col:
                                merged[r, c] = area
            diagonal = {}
            matrix = []
            for r in rows:
                cells = []
                for c in cols:
                    region = merged.get((r, c))
                    cell = ws.cell(region.min_row, region.min_col) if region else ws.cell(r, c)
                    text = clean(cell.value)
                    if cell.border.diagonalUp or cell.border.diagonalDown:
                        diagonal[cell.coordinate] = text[:160]
                    cells.append(
                        {
                            "value": text[:160] + ("…" if len(text) > 160 else ""),
                            "hit": y <= r <= y2 and x <= c <= x2,
                            "anchor": cell.coordinate if region else None,
                        }
                    )
                matrix.append({"n": r, "cells": cells})
        finally:
            book.close()
    return {
        **info,
        "columns": [get_column_letter(c) for c in cols],
        "rows": matrix,
        "merged": sorted({str(a) for a in merged.values()}),
        "diagonal": diagonal,
    }
