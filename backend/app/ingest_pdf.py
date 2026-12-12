"""Read unusual PDFs and recognize image-only pages on the worker, without cloud calls."""

from contextlib import closing
from functools import lru_cache
from threading import Lock

from .ingest_parse import ParseError, split

# PDFium requires serialized calls within one process. Workers run independently.
_pdf_lock = Lock()


@lru_cache(maxsize=1)
def _engine():
    try:
        from rapidocr import RapidOCR
    except ImportError as exc:
        raise ParseError(
            "此 PDF 含图片页。请为后台 Worker 安装 ocr 可选依赖并重启后点击重试，"
            "或上传已识别文字的 PDF。"
        ) from exc

    return RapidOCR(
        params={
            "Global.log_level": "error",
            "EngineConfig.onnxruntime.intra_op_num_threads": 1,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
        }
    )


def _recognize(page, number):
    engine = _engine()
    # Keep the longest edge bounded even for large-format scanned originals.
    longest = max(page.get_size())
    if not longest > 0:
        raise ParseError(f"PDF 第 {number} 页尺寸异常，请重新导出。")
    with closing(page.render(scale=min(3.0, 2000 / longest))) as bitmap:
        result = engine(bitmap.to_pil())
    lines = result.txts or ()
    text = "\n".join(s.strip() for s in lines if s.strip())
    if not text:
        raise ParseError(
            f"第 {number} 页是图片，OCR 未识别到文字。请检查清晰度，"
            "或移除无需识别的纯图片页后重新上传。"
        )
    return text


def render_page(path, number):
    """Render one selected page, never the whole original or its embedded scripts."""
    from io import BytesIO

    import pypdfium2 as pdf

    with _pdf_lock, pdf.PdfDocument(path) as doc:
        if not 1 <= number <= len(doc):
            raise ParseError("未能定位该页，请下载原件核对。")
        with closing(doc[number - 1]) as page:
            longest = max(page.get_size())
            if not longest > 0:
                raise ParseError("页面尺寸异常，请下载原件核对。")
            with closing(page.render(scale=min(3.0, 1650 / longest))) as bitmap:
                out = BytesIO()
                bitmap.to_pil().convert("RGB").save(out, format="JPEG", quality=87)
                return out.getvalue()


def read_compatible(path):
    import pypdfium2 as pdf
    from pypdfium2 import raw

    pieces = []
    try:
        with _pdf_lock, pdf.PdfDocument(path) as doc:
            for index in range(len(doc)):
                number = index + 1
                locator = f"第 {number} 页"
                with closing(doc[index]) as page:
                    with closing(page.get_textpage()) as layer:
                        text = layer.get_text_bounded().replace("\0", "").strip()
                    if text:
                        pieces.extend(split(text, locator))
                    elif next(page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE]), None) is not None:
                        text = _recognize(page, number)
                        pieces.extend(split(text, locator + "（OCR）", kind="ocr"))
    except pdf.PdfiumError as exc:
        if exc.err_code == raw.FPDF_ERR_PASSWORD:
            raise ParseError("此 PDF 需要打开密码。请上传你有权读取且无需密码的副本。") from exc
        raise ParseError(
            "无法读取 PDF 结构或页面。请确认原件可以打开，重新导出为 PDF 后上传新版。"
        ) from exc
    if not pieces:
        raise ParseError("PDF 中没有可读取的文字或可识别的图片页。请检查内容后重新导出。")
    return pieces
