"""Extract immutable evidence with page, paragraph or cell locations."""

import re
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

EXTENSIONS = {".txt", ".md", ".pdf", ".docx", ".xlsx"}


class ParseError(ValueError):
    """A safe explanation suitable for the document owner."""


@dataclass
class Piece:
    content: str
    locator: str
    kind: str = "text"


@dataclass
class ParsedTable:
    sheet_name: str
    range_addr: str
    headers: list[str]
    issue: str = ""
    facts: list[dict] = field(default_factory=list)
    rows: list[Piece] = field(default_factory=list)


@dataclass
class Parsed:
    pieces: list[Piece] = field(default_factory=list)
    tables: list[ParsedTable] = field(default_factory=list)


def split(text: str, locator: str, heading: str = "", kind: str = "text"):
    text = text.replace("\0", "").replace("\r", "").strip()
    prefix = heading[:180] + "\n" if heading else ""
    start = 0
    while start < len(text):
        end = min(start + 900, len(text))
        if end < len(text):
            boundary = max(text.rfind(c, start + 480, end) for c in "\n。！？；. ")
            if boundary >= 0:
                end = boundary + 1
        part = text[start:end].strip()
        if part:
            yield Piece(prefix + part, locator, kind)
        if end == len(text):
            break
        start = end - 100


def original_text(path):
    data = path.read_bytes()
    try:
        text = data.decode("utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    except UnicodeDecodeError:
        try:
            text = data.decode("gb18030")
        except UnicodeDecodeError as exc:
            raise ParseError("文本编码无法识别，请另存为 UTF-8。") from exc
    if "\0" in text:
        raise ParseError("该文件不是可读取的纯文本。")
    return text


def _text(path):
    text = original_text(path)
    headings, buf, first = [], [], 1
    pending_heading = None
    for n, line in enumerate(text.splitlines(), 1):
        m = re.match(r"^(#{1,6})\s+(.+)", line)
        if m or sum(map(len, buf)) > 1800 or not line.strip():
            yield from split("\n".join(buf), f"第 {first}–{n - 1} 行", " / ".join(headings))
            buf, first = [], n
        if m:
            headings = headings[: len(m[1]) - 1] + [m[2].strip()]
            pending_heading = n
        elif line.strip():
            pending_heading = None
            if not buf:
                first = n
            buf.append(line)
    if buf:
        yield from split("\n".join(buf), f"第 {first}–{n} 行", " / ".join(headings))
    elif pending_heading:
        yield from split(" / ".join(headings), f"第 {pending_heading} 行")


def _word(path):
    from docx import Document

    doc = Document(path)
    heading = ""
    for n, p in enumerate(doc.paragraphs, 1):
        if p.style and p.style.name.startswith("Heading"):
            heading = p.text
            yield from split(p.text, f"第 {n} 段")
        else:
            yield from split(p.text, f"第 {n} 段", heading)
    for i, table in enumerate(doc.tables, 1):
        headers = []
        for n, row in enumerate(table.rows, 1):
            cells = [cell.text.strip() for cell in row.cells]
            if n == 1:
                headers = cells
            body = "，".join(
                f"{headers[j]} = {v}" if n > 1 and j < len(headers) else v
                for j, v in enumerate(cells)
                if v
            )
            yield from split(body, f"表 {i} 第 {n} 行")


def _pdf(path):
    from pypdf import PdfReader
    from pypdf.errors import PyPdfError

    from .ingest_pdf import read_compatible

    # Keep ordinary text extraction unchanged. If any page needs the second
    # reader, restart the document before emitting chunks to avoid duplicates.
    pieces = []
    try:
        with path.open("rb") as stream:
            reader = PdfReader(stream)
            if not reader.is_encrypted:
                for n, page in enumerate(reader.pages, 1):
                    content = page.extract_text() or ""
                    if not content.replace("\0", "").strip():
                        break
                    pieces.extend(split(content, f"第 {n} 页"))
                else:
                    if pieces:
                        return pieces
    except (PyPdfError, ValueError, KeyError, IndexError, TypeError, RecursionError):
        # PDFium also handles incremental saves ending in an empty xref section.
        pass
    return read_compatible(path)


def parse(path: Path, extension: str) -> Parsed:
    if extension not in EXTENSIONS:
        raise ParseError("不支持该文件类型。")
    if extension in (".docx", ".xlsx"):
        with zipfile.ZipFile(path) as archive:
            if (
                len(archive.infolist()) > 10000
                or sum(x.file_size for x in archive.infolist()) > 128 * 1024**2
            ):
                raise ParseError("Office 文件展开后过大，请拆分后上传。")
    if extension == ".xlsx":
        from .ingest_excel import workbook

        result = Parsed(tables=list(workbook(path)))
    else:
        read = {".docx": _word, ".pdf": _pdf}.get(extension, _text)
        result = Parsed(pieces=list(read(path)))
    if not result.pieces and not result.tables:
        raise ParseError("未提取到可用文字或表格。扫描件请先进行 OCR。")
    return result
