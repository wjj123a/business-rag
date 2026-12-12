"""Original bytes are immutable. Staging keys contain the part hash to isolate retries."""

import logging
import os
import tempfile
from contextlib import contextmanager
from functools import lru_cache
from hashlib import sha256
from pathlib import Path

from .config import settings

log = logging.getLogger(__name__)


class BadUpload(ValueError):
    pass


class InvalidParts(ValueError):
    def __init__(self, numbers):
        self.numbers = set(numbers)
        labels = "、".join(str(n) for n in sorted(self.numbers))
        super().__init__(f"分片 {labels} 缺失或损坏，请重试上传。其余分片已保留。")


@lru_cache(maxsize=4)
def _client(endpoint, region, access, secret):
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=endpoint,
        region_name=region or "us-east-1",
        aws_access_key_id=access or None,
        aws_secret_access_key=secret or None,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            connect_timeout=5,
            read_timeout=60,
            retries={"total_max_attempts": 3},
        ),
    )


def s3():
    return _client(
        settings.s3_endpoint,
        settings.s3_region,
        settings.s3_access_key,
        settings.s3_secret_key,
    )


def local(key):
    root = (Path(settings.data_dir) / "objects").resolve()
    target = (root / key).resolve()
    if not target.is_relative_to(root):
        raise ValueError("invalid object key")
    return target


def staging(uid, n, digest):
    return f"parts/{uid}/{n}-{digest}"


@contextmanager
def _atomic_output(path):
    """Publish only a closed, validated file. Clean up even if the rename fails."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            tmp = Path(temp.name)
            yield temp
        os.replace(tmp, path)
        tmp = None
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def write_part(key, data, checksum):
    if settings.s3_endpoint:
        return s3().put_object(Bucket=settings.s3_bucket, Key=key, Body=data)["ETag"]
    with _atomic_output(local(key)) as temp:
        temp.write(data)
    return checksum


def remove(key):
    if settings.s3_endpoint:
        s3().delete_object(Bucket=settings.s3_bucket, Key=key)
    else:
        local(key).unlink(missing_ok=True)


def confirmed(uid, part):
    """An old database row alone cannot guarantee the staged bytes still exist."""
    key = staging(uid, part.part_no, part.checksum)
    if not settings.s3_endpoint:
        try:
            return local(key).stat().st_size == part.size
        except FileNotFoundError:
            return False
    from botocore.exceptions import ClientError

    try:
        info = s3().head_object(Bucket=settings.s3_bucket, Key=key)
    except ClientError as exc:
        if exc.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
            return False
        raise
    return info["ContentLength"] == part.size and info["ETag"] == part.etag


@contextmanager
def stream(key):
    if settings.s3_endpoint:
        body = s3().get_object(Bucket=settings.s3_bucket, Key=key)["Body"]
        try:
            yield body
        finally:
            body.close()
    else:
        with local(key).open("rb") as f:
            yield f


@contextmanager
def original(key):
    if settings.s3_endpoint:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "original"
            s3().download_file(settings.s3_bucket, key, str(p))
            yield p
    else:
        yield local(key)


def _s3_merge(task, parts):
    client = s3()
    dest = {"Bucket": settings.s3_bucket, "Key": task.object_key}
    uid = client.create_multipart_upload(**dest)["UploadId"]
    task.storage_id = uid
    ready = []
    try:
        for p in parts:
            src = {
                "Bucket": settings.s3_bucket,
                "Key": staging(task.id, p.part_no, p.checksum),
            }
            r = client.upload_part_copy(**dest, UploadId=uid, PartNumber=p.part_no, CopySource=src)
            ready.append({"PartNumber": p.part_no, "ETag": r["CopyPartResult"]["ETag"]})
        client.complete_multipart_upload(**dest, UploadId=uid, MultipartUpload={"Parts": ready})
    except Exception:
        try:
            client.abort_multipart_upload(**dest, UploadId=uid)
        except Exception:  # noqa: BLE001 - preserve the original multipart failure
            log.warning("未完成分片待存储桶生命周期清理，任务 %s", task.id)
        raise


def _local_merge(task, parts):
    digest = sha256()
    invalid = []
    with _atomic_output(local(task.object_key)) as out:
        for part in parts:
            chunk_hash = sha256()
            start = out.tell()
            key = staging(task.id, part.part_no, part.checksum)
            try:
                with stream(key) as inp:
                    for data in iter(lambda: inp.read(1024 * 1024), b""):
                        out.write(data)
                        chunk_hash.update(data)
                        digest.update(data)
            except FileNotFoundError:
                invalid.append(part.part_no)
                continue
            if out.tell() - start != part.size or chunk_hash.hexdigest() != part.checksum:
                invalid.append(part.part_no)
        if invalid:
            raise InvalidParts(invalid)
        if out.tell() != task.size or digest.hexdigest() != task.sha256:
            raise BadUpload("文件大小或 SHA-256 不一致，请重新选择原文件。")


def merge(task, parts):
    if not settings.s3_endpoint:
        return _local_merge(task, parts)
    # Server-side copies do not pass through Python, so verify the final S3 object.
    _s3_merge(task, parts)
    digest = sha256()
    size = 0
    with stream(task.object_key) as inp:
        for data in iter(lambda: inp.read(1024 * 1024), b""):
            size += len(data)
            digest.update(data)
    if size != task.size or digest.hexdigest() != task.sha256:
        remove(task.object_key)
        raise BadUpload("文件大小或 SHA-256 不一致，请重新选择原文件。")


def cleanup(keys):
    for key in keys:
        try:
            remove(key)
        except Exception:  # noqa: BLE001 - cleanup must not invalidate a committed upload
            log.warning("临时对象待清理")


@lru_cache(maxsize=2)
def _redis(url):
    from redis import Redis

    return Redis.from_url(url, socket_connect_timeout=0.5, socket_timeout=0.5)


def remember(uid, numbers, *, replace=False):
    """DB rows remain authoritative. Resume repairs stale/missing bitmaps."""
    if not settings.redis_url:
        return
    key = "rag:upload:" + uid
    try:
        cache = _redis(settings.redis_url)
        if replace and cache.exists(key):
            bits = cache.get(key) or b""
            cached = {i * 8 + j + 1 for i, b in enumerate(bits) for j in range(8) if b & (128 >> j)}
            if cached == set(numbers):
                return
        pipe = cache.pipeline()
        if replace:
            pipe.delete(key)
        for n in numbers:
            pipe.setbit(key, n - 1, 1)
        pipe.expire(key, 86400)
        pipe.execute()
    except Exception:  # noqa: BLE001 - optional cache cannot block durable uploads
        log.debug("Redis 不可用，继续使用已持久化的分片记录")
