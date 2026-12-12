"""Shop-scoped publication of reviewed text and storefront assets.

Internal publication alone grants no public access. Each excerpt is a separate copy
bound to the exact source version. The guide rechecks eligibility on every read.
"""

import io
import re
from pathlib import Path
from typing import Annotated
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from PIL import Image, ImageOps
from pydantic import Field
from sqlalchemy import func, or_, select

from . import auth, ingest_storage
from .commerce import managed_shop, public_shop
from .db import get_db
from .models import (
    Document,
    DocumentChunk,
    DocumentVersion,
    KnowledgeBase,
    KnowledgeCandidate,
    Product,
    ProductMedia,
    PublicExcerpt,
    SheetTable,
    StoredFile,
    utcnow,
)
from .shop_orders import Input, lock_one
from .ticket_safety import public_copy, sensitive

router = APIRouter()
management = APIRouter(prefix="/merchant/{shop_id}/guide")
MAX_MEDIA = 12 * 1024 * 1024
BUILTINS = Path(__file__).parent / "guide_assets"
MIME = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
}
NO_CACHE = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
}


def eligible_versions(shop_id):
    v = DocumentVersion
    now = utcnow()
    return (
        select(v.id)
        .join(Document, Document.id == v.document_id)
        .join(KnowledgeBase, KnowledgeBase.id == Document.kb_id)
        .join(StoredFile, StoredFile.id == v.file_id)
        .where(
            KnowledgeBase.shop_id == shop_id,
            # Older unclassified libraries use the empty string. Operations reports
            # and unfamiliar library types must not surface in the review picker.
            KnowledgeBase.kind.in_(("", "general", "product", "policy", "promotion")),
            StoredFile.shop_id == shop_id,
            v.status == "published",
            or_(v.valid_from.is_(None), v.valid_from <= now),
            or_(v.valid_to.is_(None), v.valid_to > now),
            ~func.lower(StoredFile.object_key).like("%.xlsx"),
            ~func.lower(Document.title).like("%.xlsx"),
            ~func.lower(StoredFile.mime).contains("spreadsheet"),
            ~select(SheetTable.id).where(SheetTable.version_id == v.id).exists(),
        )
    )


def valid_public_versions(db, shop_id):
    """Eligible *sources*, never a blanket grant to their underlying chunks."""
    return set(db.scalars(eligible_versions(shop_id)))


def check_product(db, shop_id, product_id):
    if product_id is None:
        return
    if not db.scalar(select(Product.id).filter_by(shop_id=shop_id, id=product_id)):
        raise HTTPException(404, "本店没有该商品")


@management.get("")
def overview(shop=Depends(managed_shop), db=Depends(get_db)):
    versions = db.execute(
        eligible_versions(shop.id)
        .add_columns(KnowledgeBase.name, Document.title, DocumentVersion.version_no)
        .order_by(DocumentVersion.created_at.desc())
    ).all()
    products = db.scalars(select(Product).filter_by(shop_id=shop.id).order_by(Product.code)).all()
    excerpts = db.execute(
        select(PublicExcerpt, DocumentChunk.id)
        .outerjoin(
            DocumentChunk,
            (DocumentChunk.id == PublicExcerpt.chunk_id)
            & (DocumentChunk.version_id == PublicExcerpt.version_id),
        )
        .where(PublicExcerpt.shop_id == shop.id)
        .order_by(PublicExcerpt.created_at.desc())
    )
    media = db.scalars(
        select(ProductMedia).filter_by(shop_id=shop.id).order_by(ProductMedia.created_at.desc())
    )
    candidates = dict(
        db.execute(
            select(KnowledgeCandidate.excerpt_id, KnowledgeCandidate.id).where(
                KnowledgeCandidate.shop_id == shop.id
            )
        ).all()
    )
    return {
        "code": shop.code,
        "products": [
            {"id": p.id, "name": p.name, "code": p.code, "active": p.active} for p in products
        ],
        "versions": [{"id": i, "kb": k, "title": t, "version_no": n} for i, k, t, n in versions],
        "excerpts": [
            {
                "id": e.id,
                "title": e.title,
                "text": e.text,
                "active": e.active,
                "product_id": e.product_id,
                "version_id": e.version_id,
                "source_ok": not e.version_id or bool(chunk_id),
                "builtin": bool(e.seed_key),
                "candidate_id": candidates.get(e.id),
            }
            for e, chunk_id in excerpts
        ],
        "media": [
            {
                "id": m.id,
                "caption": m.caption,
                "kind": m.kind,
                "active": m.active,
                "product_id": m.product_id,
                "builtin": bool(m.seed_key),
            }
            for m in media
        ],
    }


@management.get("/versions/{version_id}/chunks")
def chunks(
    version_id: str, offset: int = Query(0, ge=0), shop=Depends(managed_shop), db=Depends(get_db)
):
    if not db.scalar(eligible_versions(shop.id).where(DocumentVersion.id == version_id)):
        raise HTTPException(404, "该资料不可用于对客审核")
    match = DocumentChunk.version_id == version_id
    total = db.scalar(select(func.count()).select_from(DocumentChunk).where(match))
    rows = db.scalars(
        select(DocumentChunk).where(match).order_by(DocumentChunk.chunk_no).offset(offset).limit(10)
    )
    return {
        "total": total,
        "items": [{"id": c.id, "locator": c.locator, "text": c.content} for c in rows],
    }


class Review(Input):
    title: str = Field(min_length=1, max_length=80)
    text: str = Field(min_length=1, max_length=1800)
    product_id: str | None = None
    chunk_id: str | None = None
    reviewed: bool


@management.post("/excerpts", status_code=201)
def publish(data: Review, shop=Depends(managed_shop), user=Depends(auth.admin), db=Depends(get_db)):
    if not data.reviewed:
        raise HTTPException(422, "请先审核将对顾客公开的内容")
    public_copy(data.title, data.text)
    check_product(db, shop.id, data.product_id)
    vid = None
    if data.chunk_id is not None:
        vid = db.scalar(
            select(DocumentChunk.version_id).where(
                DocumentChunk.id == data.chunk_id,
                DocumentChunk.version_id.in_(eligible_versions(shop.id)),
            )
        )
        if not vid:
            raise HTTPException(404, "来源已失效，请重新选择")
        lock_one(db, DocumentVersion, DocumentVersion.id == vid)
        if not db.scalar(eligible_versions(shop.id).where(DocumentVersion.id == vid)):
            raise HTTPException(409, "来源已失效，请重新选择")
    entry = PublicExcerpt(
        shop_id=shop.id,
        version_id=vid,
        chunk_id=data.chunk_id,
        product_id=data.product_id,
        title=data.title,
        text=data.text,
        active=True,
        reviewer_id=user.id,
    )
    db.add(entry)
    db.flush()
    result = {"id": entry.id}
    db.commit()
    return result


class Visibility(Input):
    active: bool


@management.patch("/excerpts/{entry_id}")
def toggle_excerpt(
    entry_id: str,
    data: Visibility,
    shop=Depends(managed_shop),
    user=Depends(auth.admin),
    db=Depends(get_db),
):
    entry = lock_one(
        db, PublicExcerpt, PublicExcerpt.id == entry_id, PublicExcerpt.shop_id == shop.id
    )
    if db.scalar(select(KnowledgeCandidate.id).filter_by(excerpt_id=entry.id)):
        raise HTTPException(409, "请在工单与知识改进中审核或撤回该版本")
    if data.active:
        if entry.version_id and (
            entry.version_id not in valid_public_versions(db, shop.id)
            or not db.scalar(
                select(DocumentChunk.id).filter_by(id=entry.chunk_id, version_id=entry.version_id)
            )
        ):
            raise HTTPException(409, "来源已失效，请审核当前版本")
        public_copy(entry.title, entry.text)
        check_product(db, shop.id, entry.product_id)
        entry.reviewer_id = user.id
    entry.active = data.active
    db.commit()
    return {"active": data.active}


def _boxes(buf):
    """Walk one level of ISO BMFF boxes, rejecting truncated or oversized lengths."""
    pos = 0
    while pos < len(buf):
        if len(buf) - pos < 8:
            raise ValueError
        length = int.from_bytes(buf[pos : pos + 4], "big")
        head = 8
        if length == 1:
            length = int.from_bytes(buf[pos + 8 : pos + 16], "big")
            head = 16
        elif length == 0:
            length = len(buf) - pos
        if length < head or pos + length > len(buf):
            raise ValueError
        yield bytes(buf[pos + 4 : pos + 8]), buf[pos + head : pos + length]
        pos += length


def _box(buf, key):
    for name, value in _boxes(buf):
        if name == key:
            return value
    raise ValueError


def _validate_mp4(raw):
    # Require a self-contained H.264 video, not just a renamed file with 'ftyp'.
    buf = memoryview(raw)
    if bytes(buf[4:8]) != b"ftyp" or len(_box(buf, b"ftyp")) < 8 or not _box(buf, b"mdat"):
        raise ValueError
    video = False
    for name, track in _boxes(_box(buf, b"moov")):
        if name != b"trak":
            continue
        media = _box(track, b"mdia")
        kind = bytes(_box(media, b"hdlr")[8:12])
        if kind not in (b"vide", b"soun"):
            raise ValueError
        info = _box(media, b"minf")
        refs = _box(_box(info, b"dinf"), b"dref")
        if int.from_bytes(refs[4:8], "big") != 1 or len(refs) != 20:
            raise ValueError
        if bytes(_box(refs[8:], b"url ")) != b"\0\0\0\1":
            raise ValueError
        if kind == b"soun":
            continue
        table = _box(info, b"stbl")
        descriptions = _box(table, b"stsd")
        sample = _box(descriptions[8:], b"avc1")
        if len(_box(sample[78:], b"avcC")) < 7 or bytes(sample[6:8]) != b"\0\1":
            raise ValueError
        video = True
    if not video:
        raise ValueError


def checked_bytes(raw, ext):
    if ext not in MIME:
        raise HTTPException(415, "仅支持 JPG、PNG、WebP 图片和 H.264 MP4 视频")
    try:
        if ext == ".mp4":
            _validate_mp4(raw)
            return "video", raw
        # Decode and write fresh pixels. Discard metadata and trailing payloads.
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as image:
            if Image.MIME.get(image.format) != MIME[ext] or image.width * image.height > 12_000_000:
                raise ValueError
            if getattr(image, "is_animated", False):
                raise ValueError
            fmt = image.format
            photo = ImageOps.exif_transpose(image).convert("RGBA" if fmt != "JPEG" else "RGB")
            photo.info.clear()
            output = io.BytesIO()
            photo.save(output, format=fmt, quality=92)
            return "image", output.getvalue()
    except (ValueError, OSError, SyntaxError, Image.DecompressionBombError) as exc:
        raise HTTPException(
            422, "无法读取素材。请上传不超过 1200 万像素的静态图片或 H.264 MP4 视频"
        ) from exc


@management.post("/media", status_code=201)
def upload(
    product_id: Annotated[str, Form()],
    caption: Annotated[str, Form()],
    file: Annotated[UploadFile, File()],
    shop=Depends(managed_shop),
    db=Depends(get_db),
):
    check_product(db, shop.id, product_id)
    caption = caption.strip()
    if not 1 <= len(caption) <= 180 or "\0" in caption:
        raise HTTPException(422, "请填写 1 至 180 字的素材说明")
    raw = file.file.read(MAX_MEDIA + 1)
    if len(raw) > MAX_MEDIA:
        raise HTTPException(413, "单个素材不能超过 12 MiB")
    ext = Path(file.filename or "").suffix.lower()
    kind, clean = checked_bytes(raw, ext)
    if len(clean) > MAX_MEDIA:
        raise HTTPException(413, "处理后超过 12 MiB，请压缩图片")
    key = f"guide/{uuid4().hex}{ext}"
    path = ingest_storage.local(key)
    path.parent.mkdir(exist_ok=True, parents=True)
    try:
        path.write_bytes(clean)
        media = ProductMedia(
            shop_id=shop.id,
            product_id=product_id,
            caption=caption,
            kind=kind,
            object_key=key,
            active=False,
        )
        db.add(media)
        db.flush()
        result = {"id": media.id}
        db.commit()
        return result
    except Exception:
        path.unlink(missing_ok=True)
        raise


def media_path(media):
    key = media.object_key
    if re.fullmatch(r"builtin/[a-zA-Z0-9_.-]+", key):
        path = BUILTINS / key.split("/", 1)[1]
    elif re.fullmatch(r"guide/[a-f0-9]{32}\.[a-z0-9]+", key):
        path = ingest_storage.local(key)
    else:
        raise HTTPException(404, "素材不存在")
    ext = path.suffix.lower()
    if ext not in MIME or not path.is_file() or (ext == ".mp4") != (media.kind == "video"):
        raise HTTPException(404, "素材不存在")
    return path


def published_media(db, shop, product_ids):
    """Public metadata for an already-scoped catalog. Keep storage keys internal."""
    if not product_ids:
        return
    rows = db.scalars(
        select(ProductMedia)
        .where(
            ProductMedia.shop_id == shop.id,
            ProductMedia.product_id.in_(product_ids),
            ProductMedia.active.is_(True),
        )
        .order_by(ProductMedia.id)
    )
    for media in rows:
        if sensitive(media.caption):
            continue
        try:
            media_path(media)
        except HTTPException:
            continue
        yield (
            {
                "id": media.id,
                "product_id": media.product_id,
                "kind": media.kind,
                "caption": media.caption,
                "url": f"/api/store/{quote(shop.code, safe='')}/media/{media.id}",
            },
            media.object_key,
        )


@management.patch("/media/{media_id}")
def toggle_media(media_id: str, data: Visibility, shop=Depends(managed_shop), db=Depends(get_db)):
    media = lock_one(db, ProductMedia, ProductMedia.id == media_id, ProductMedia.shop_id == shop.id)
    if data.active:
        check_product(db, shop.id, media.product_id)
        media_path(media)
    media.active = data.active
    db.commit()
    return {"active": data.active}


def send_media(media):
    path = media_path(media)
    return FileResponse(path, media_type=MIME[path.suffix.lower()], headers=NO_CACHE)


@management.get("/media/{media_id}/preview")
def preview(media_id: str, shop=Depends(managed_shop), db=Depends(get_db)):
    media = db.scalar(select(ProductMedia).filter_by(id=media_id, shop_id=shop.id))
    if not media:
        raise HTTPException(404, "素材不存在")
    return send_media(media)


@router.get("/store/{code}/media/{media_id}")
def storefront_media(media_id: str, shop=Depends(public_shop), db=Depends(get_db)):
    media = db.scalar(
        select(ProductMedia)
        .join(Product)
        .where(
            ProductMedia.id == media_id,
            ProductMedia.shop_id == shop.id,
            ProductMedia.active.is_(True),
            Product.shop_id == shop.id,
            Product.active.is_(True),
        )
    )
    if not media:
        raise HTTPException(404, "素材不可用")
    return send_media(media)


router.include_router(management)
