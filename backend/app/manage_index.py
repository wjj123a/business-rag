"""Install the pinned local encoder or rebuild published document indexes."""

import argparse
import hashlib
import shutil
import sys
import tempfile
import urllib.request
from pathlib import Path

REVISION = "75c43b069aac4d136ba6bc1122f995fedcfd2781"
BASE = f"https://huggingface.co/Xenova/bge-small-zh-v1.5/resolve/{REVISION}"
FILES = {
    "model.onnx": (
        "onnx/model_quantized.onnx",
        "15b717c382bcb518ba457b93ea6850ede7f4f1cd8937454aa06972366cd19bcc",
    ),
    "tokenizer.json": (
        "tokenizer.json",
        "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26",
    ),
}


class CommandError(Exception):
    """Safe to display even when service URLs contain credentials."""


def verify(path, expected):
    with path.open("rb") as source:
        actual = hashlib.file_digest(source, "sha256").hexdigest()
    if actual != expected:
        raise CommandError(f"{path.name} 的 SHA256 不匹配。保留已有文件，请核对来源或选择新目录。")


def download(directory):
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=directory) as staging:
        pending = []
        for name, (remote, digest) in FILES.items():
            target = directory / name
            if target.exists():
                verify(target, digest)
                print(f"已校验，跳过 {target}")
                continue
            temp = Path(staging) / name
            print(f"正在下载 {name}", flush=True)
            with (
                urllib.request.urlopen(f"{BASE}/{remote}", timeout=90) as source,
                temp.open("wb") as out,
            ):
                shutil.copyfileobj(source, out, length=1024 * 1024)
            verify(temp, digest)
            pending.append((temp, target, digest))
        for temp, target, digest in pending:
            # Same filesystem. Publish complete files without replacing a concurrent install.
            try:
                target.hardlink_to(temp)
            except FileExistsError:
                verify(target, digest)
            print(f"已校验 {target}")


def rebuild(version_id=None):
    from sqlalchemy import select

    from .db import SessionLocal
    from .models import DocumentChunk, DocumentVersion
    from .rag_search import embeds_enabled, index_version

    if not embeds_enabled():
        raise CommandError("未启用向量模型，请配置 LOCAL_EMBEDDING_DIR 或独立的云端向量服务。")
    # Historical versions remain searchable with as_of, so include all published windows.
    published = select(DocumentVersion.id).where(DocumentVersion.status == "published")
    if version_id is not None:
        published = published.where(DocumentVersion.id == version_id)
    with SessionLocal() as db:
        ids = db.scalars(published.order_by(DocumentVersion.id)).all()
    if not ids:
        raise CommandError("未找到匹配的已发布版本，请核对数据库及版本 ID。")
    failed = 0
    for vid in ids:
        try:
            with SessionLocal() as db:
                if not db.scalar(published.where(DocumentVersion.id == vid)):
                    raise CommandError("版本已下架")
                if not db.scalar(
                    select(DocumentChunk.id).where(DocumentChunk.version_id == vid).limit(1)
                ):
                    raise CommandError("该版本没有可索引的分块")
                index_version(db, vid)
            print(f"已重建 {vid}", flush=True)
        except Exception as exc:  # noqa: BLE001 - isolate each version, including native ONNX failures
            failed += 1
            print(f"重建失败 {vid}，{reason(exc)}", file=sys.stderr)
    print(f"成功 {len(ids) - failed}，失败 {failed}")
    return int(failed > 0)


def reason(exc):
    if isinstance(exc, CommandError):
        return str(exc)
    if isinstance(exc, FileNotFoundError):
        return "未找到文件，请检查模型目录中的 model.onnx 和 tokenizer.json"
    if isinstance(exc, PermissionError):
        return "文件访问被拒绝，请核对模型目录和数据目录的读写权限"
    if isinstance(exc, ImportError):
        return "缺少依赖，请确认当前环境已安装所需的 Python 包"
    cause = exc.__cause__ or exc
    status = getattr(cause, "status", None) or getattr(
        getattr(cause, "response", None), "status_code", None
    )
    if isinstance(status, int):
        return f"{type(cause).__name__}，HTTP {status}，请检查下载地址或服务配置"
    return f"{type(exc).__name__}，请检查模型文件、依赖、维度和服务配置"


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    install = commands.add_parser("download", help="下载并校验固定版本的中文 BGE 模型")
    install.add_argument("--directory", type=Path, help="模型目录，默认读取 LOCAL_EMBEDDING_DIR")
    build = commands.add_parser("rebuild", help="重建全部已发布版本的向量索引，包含历史版本")
    build.add_argument("--version-id", help="仅处理指定的已发布版本")
    args = parser.parse_args(argv)
    try:
        if args.action == "rebuild":
            return rebuild(args.version_id)
        directory = args.directory
        if directory is None:
            from .config import settings

            if not settings.local_embedding_dir:
                raise CommandError("请提供 --directory 或设置 LOCAL_EMBEDDING_DIR。")
            directory = Path(settings.local_embedding_dir)
        download(directory)
        return 0
    except Exception as exc:  # noqa: BLE001 - CLI must not print credentials in provider/DB exceptions
        print(f"操作失败，{reason(exc)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
