"""Create independent copies of the built-in examples for a new workspace."""

import mimetypes
from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
from uuid import uuid4

from sqlalchemy import select

from . import ingest_storage as storage
from .ingest_worker import enqueue, locked
from .models import Document, DocumentVersion, KnowledgeBase, Shop, StoredFile, UploadTask


@contextmanager
def seed_samples(db, kb, user):
    """Stage originals and jobs. The caller commits registration inside this context."""
    # bootstrap also imports auth, which calls this function during registration.
    from .bootstrap import samples

    db.flush()
    locked(db, KnowledgeBase, kb.id)
    shop = db.get(Shop, kb.shop_id)
    if not user.is_admin or not user.workspace_id or shop.workspace_id != user.workspace_id:
        raise ValueError("示例资料只能初始化到注册管理员自己的工作空间")

    titles = set(db.scalars(select(Document.title).where(Document.kb_id == kb.id)))
    created = []
    try:
        for name, raw in samples():
            if name in titles:
                continue
            key = f"originals/{uuid4().hex}{Path(name).suffix}"
            digest = sha256(raw).hexdigest()
            # Include writes whose S3 response could be lost after storage succeeded.
            created.append(key)
            storage.write_part(key, raw, digest)
            file = StoredFile(
                shop_id=kb.shop_id,
                sha256=digest,
                size=len(raw),
                object_key=key,
                mime=mimetypes.guess_type(name)[0] or "application/octet-stream",
            )
            doc = Document(kb_id=kb.id, title=name)
            db.add_all([file, doc])
            db.flush()
            version = DocumentVersion(document_id=doc.id, file_id=file.id, version_no=1)
            db.add(version)
            db.flush()
            # Match the normal completed-upload receipt for filename and deduplication.
            db.add(
                UploadTask(
                    kb_id=kb.id,
                    user_id=user.id,
                    filename=name,
                    size=len(raw),
                    sha256=digest,
                    part_size=len(raw),
                    status="completed",
                    object_key=key,
                    version_id=version.id,
                )
            )
            enqueue(db, version, "parse").auto_publish = True
            titles.add(name)
        db.flush()
        yield
    except Exception:
        storage.cleanup(created)
        raise
