"""Read a screenshot for a customer to review. Never post a message or persist an image."""

import asyncio
import io
from collections import defaultdict, deque
from functools import lru_cache
from pathlib import Path
from threading import BoundedSemaphore, Lock

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from PIL import Image, ImageOps
from starlette.concurrency import run_in_threadpool

from . import auth, guide, ticket_safety

router = APIRouter(prefix="/store/{code}/guide")
FORMATS = {"image/jpeg": "JPEG", "image/png": "PNG", "image/webp": "WEBP"}
MAX_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 12_000_000
TOO_LARGE = "请选择 5 MB 以内的图片。"
BUSY = "识别请求较多，请稍后重试。"
attempts = defaultdict(deque)
_uploads = BoundedSemaphore(2)
_inference = Lock()


@lru_cache(maxsize=1)
def _engine():
    import rapidocr

    # Explicit paths prevent RapidOCR from downloading missing models on a customer request.
    directory = Path(rapidocr.__file__).parent / "models"
    paths = {
        "Det.model_path": directory / "PP-OCRv6_det_small.onnx",
        "Rec.model_path": directory / "PP-OCRv6_rec_small.onnx",
        "Cls.model_path": directory / "ch_ppocr_mobile_v2.0_cls_mobile.onnx",
    }
    if not all(model.is_file() for model in paths.values()):
        raise FileNotFoundError("Offline OCR weights missing")
    return rapidocr.RapidOCR(
        params={
            "Global.log_level": "error",
            "EngineConfig.onnxruntime.intra_op_num_threads": 1,
            "EngineConfig.onnxruntime.inter_op_num_threads": 1,
            **{key: str(path) for key, path in paths.items()},
        }
    )


def _decode(data, media_type):
    try:
        with Image.open(data, formats=[FORMATS[media_type]]) as image:
            if image.width * image.height > MAX_PIXELS or max(image.size) > 8192:
                raise HTTPException(413, "图片尺寸过大，请裁剪到需要识别的区域。")
            if getattr(image, "is_animated", False):
                raise HTTPException(415, "仅支持静态图片，请截取一帧后上传。")
            image.thumbnail((1800, 1800))
            oriented = ImageOps.exif_transpose(image)
            if "A" in oriented.getbands() or "transparency" in oriented.info:
                layer = oriented.convert("RGBA")
                paper = Image.new("RGB", layer.size, "white")
                paper.paste(layer, mask=layer.getchannel("A"))
                return paper
            return oriented.convert("RGB")
    except Image.DecompressionBombError:
        raise HTTPException(413, "图片像素过高，请裁剪后重试。") from None
    except (OSError, ValueError, SyntaxError, OverflowError):
        raise HTTPException(415, "图片无法读取，请选择完整的 PNG、JPG 或 WebP 图片。") from None


def _recognize(data, media_type):
    # Hold the lock in the worker until inference actually returns, even on cancellation.
    if not _inference.acquire(blocking=False):
        raise HTTPException(429, BUSY)
    try:
        with _decode(data, media_type) as image:
            try:
                engine = _engine()
                lines = engine(image).txts or ()
            except Exception:  # noqa: BLE001 -- isolate native OCR errors and model paths
                raise HTTPException(503, "暂时无法识别图片，请稍后重试或手动输入。") from None
        text = ticket_safety.clean("\n".join(line.strip() for line in lines if line.strip()))
        if not text:
            raise HTTPException(422, "没有读到文字，请换用清晰的截图或手动输入。")
        if len(text) > 2000:
            raise HTTPException(422, "文字过多，请裁剪后再识别。")
        if ticket_safety.sensitive(text):
            raise HTTPException(422, "可能含有私人信息，请遮住电话、地址、单号或凭证后重试。")
        return text
    finally:
        _inference.release()


@router.post("/image")
async def read_image(request: Request, who=Depends(guide.owner)):
    auth.limit_attempts(request, attempts, 10 if who.customer else 6, 60)
    media_type = request.headers.get("content-type", "").split(";")[0].strip().lower()
    if media_type not in FORMATS:
        raise HTTPException(415, "请选择 PNG、JPG 或 WebP 图片。")
    declared = request.headers.get("content-length")
    if declared is not None:
        if not declared.isascii() or not declared.isdigit() or len(declared) > 12:
            raise HTTPException(400, "图片请求长度无效。")
        if int(declared) > MAX_BYTES:
            raise HTTPException(413, TOO_LARGE)
    if not _uploads.acquire(blocking=False):
        raise HTTPException(429, BUSY)
    try:
        # Raw image bodies avoid multipart's temporary file spooling.
        data = io.BytesIO()
        async with asyncio.timeout(15):
            async for chunk in request.stream():
                if data.tell() + len(chunk) > MAX_BYTES:
                    raise HTTPException(413, TOO_LARGE)
                data.write(chunk)
        if not data.tell():
            raise HTTPException(422, "图片为空，请重新选择。")
        text = await run_in_threadpool(_recognize, data, media_type)
        return JSONResponse({"text": text}, headers={"Cache-Control": "private, no-store"})
    except TimeoutError:
        raise HTTPException(408, "图片上传超时，请重试。") from None
    finally:
        _uploads.release()
