import logging
import time
from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from threading import Lock
from typing import Literal
from uuid import uuid4

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from .config import settings
from .db import get_db
from .models import KnowledgeBase, Member, Shop, User

router = APIRouter()
hasher = PasswordHasher(memory_cost=32768, parallelism=1)
roles = {"viewer": 1, "editor": 2, "admin": 3}
bearer = HTTPBearer(auto_error=False)
attempts = defaultdict(deque)
registration_attempts = defaultdict(deque)
lock = Lock()
log = logging.getLogger(__name__)


class Login(BaseModel):
    username: str = Field(min_length=1, max_length=80, pattern=r"^[\w.@-]+$")
    password: str = Field(min_length=1, max_length=256)


class CreateUser(Login):
    password: str = Field(min_length=12, max_length=256)


class Registration(CreateUser):
    # The server alone selects the role, workspace and initial data.
    model_config = {"extra": "forbid"}


class KB(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: str = Field(default="general", max_length=40)
    shop_id: str | None = None


class Grant(BaseModel):
    user_id: str
    role: Literal["admin", "editor", "viewer"]


def user_view(u):
    return {"id": u.id, "username": u.username, "is_admin": u.is_admin}


def commit(db):
    try:
        db.commit()
    except IntegrityError as ex:
        db.rollback()
        raise HTTPException(409, "记录已存在或关联对象不可用") from ex


def secret():
    if len(settings.jwt_secret) < 32:
        raise HTTPException(503, "请设置至少 32 位随机 JWT_SECRET")
    return settings.jwt_secret


def user_from_token(db, token):
    try:
        uid = jwt.decode(
            token, secret(), algorithms=["HS256"], options={"require": ["exp", "sub"]}
        )["sub"]
    except (jwt.InvalidTokenError, TypeError):
        raise HTTPException(401, "请重新登录")
    u = db.get(User, uid, populate_existing=True)
    if not u or not u.active:
        raise HTTPException(401, "账号不可用")
    return u


def current_user(cred: HTTPAuthorizationCredentials | None = Depends(bearer), db=Depends(get_db)):
    if not cred:
        raise HTTPException(401, "请先登录")
    return user_from_token(db, cred.credentials)


def admin(user=Depends(current_user)):
    if not user.is_admin:
        raise HTTPException(403, "需要工作空间管理员权限")
    return user


def accessible_kbs(user):
    q = select(KnowledgeBase).join(Shop).where(Shop.workspace_id == user.workspace_id)
    if not user.is_admin:
        q = q.join(Member, Member.kb_id == KnowledgeBase.id).where(Member.user_id == user.id)
    return q


def membership(db, user, kb_id):
    kb = db.get(KnowledgeBase, kb_id)
    shop = db.get(Shop, kb.shop_id) if kb else None
    if not shop or shop.workspace_id != user.workspace_id:
        return None
    if user.is_admin:
        return "admin"
    return db.scalar(select(Member.role).where(Member.user_id == user.id, Member.kb_id == kb_id))


def require_kb(db, user, kb_id, role="viewer"):
    kb = db.get(KnowledgeBase, kb_id)
    if not kb or roles.get(membership(db, user, kb_id), 0) < roles[role]:
        raise HTTPException(403, "没有该知识库的访问权限")
    return kb


def limit_attempts(request, buckets, limit, window):
    key = request.client.host if request.client else "local"
    with lock:
        now = time.monotonic()
        if len(buckets) >= 1024:
            for address in [
                k for k, times in buckets.items() if not times or times[-1] <= now - window
            ]:
                del buckets[address]
        q = buckets[key]
        while q and q[0] <= now - window:
            q.popleft()
        if len(q) >= limit:
            raise HTTPException(429, "请求过于频繁，请稍后再试")
        q.append(now)


@router.post("/login")
def login(data: Login, request: Request, db=Depends(get_db)):
    limit_attempts(request, attempts, 12, 60)
    u = db.scalar(select(User).where(User.username == data.username))
    try:
        ok = u and u.active and hasher.verify(u.password_hash, data.password)
    except (VerificationError, InvalidHashError):
        ok = False
    if not ok:
        raise HTTPException(401, "用户名或密码错误")
    return session_response(u)


def session_response(u):
    return {
        "user": user_view(u),
        "token": jwt.encode(
            {"sub": u.id, "exp": datetime.now(UTC) + timedelta(hours=8)},
            secret(),
            algorithm="HS256",
        ),
    }


@router.post("/register", status_code=201)
def register(data: Registration, request: Request, db=Depends(get_db)):
    from .commerce import seed_catalog
    from .seed import seed_samples

    limit_attempts(request, registration_attempts, 5, 600)
    if data.username.casefold() == "admin" or db.scalar(
        select(User.id).where(User.username == data.username)
    ):
        raise HTTPException(409, "该用户名已被使用，请换一个用户名。")
    workspace = uuid4().hex
    user = User(
        username=data.username,
        password_hash=hasher.hash(data.password),
        is_admin=True,
        workspace_id=workspace,
    )
    shop = Shop(name=f"{data.username} 的店铺", code=workspace, workspace_id=workspace)
    db.add_all([user, shop])
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "该用户名已被使用，请换一个用户名。") from exc
    kb = KnowledgeBase(shop_id=shop.id, name="电商示例库", kind="general")
    db.add(kb)
    db.flush()
    result = session_response(user)
    try:
        seed_catalog(db, shop)
        with seed_samples(db, kb, user):
            db.commit()
    except Exception as exc:
        db.rollback()
        log.error("Sample initialization failed (%s)", type(exc).__name__)
        raise HTTPException(503, "示例资料初始化失败，请稍后重新注册。") from exc
    return result


@router.get("/me")
def me(user=Depends(current_user)):
    return user_view(user)


@router.get("/status")
def status(user=Depends(current_user)):
    s = settings
    return {
        "llm": bool(s.api_key and s.llm_model),
        "llm_model": s.llm_model if s.api_key else None,
        "embedding": bool(s.local_embedding_dir or (s.embedding_model and s.embedding_api_key)),
        "rerank": bool(s.rerank_url and s.rerank_api_key),
        "search": "Elasticsearch" if s.es_url else "本地 BM25",
        "storage": "S3" if s.s3_endpoint else "本地文件",
        "queue": "Kafka" if s.kafka_bootstrap else "数据库任务队列",
    }


@router.get("/users")
def users(user=Depends(admin), db=Depends(get_db)):
    q = select(User).where(User.workspace_id == user.workspace_id).order_by(User.username)
    return [user_view(u) for u in db.scalars(q)]


@router.post("/users")
def create_user(data: CreateUser, user=Depends(admin), db=Depends(get_db)):
    u = User(
        username=data.username,
        password_hash=hasher.hash(data.password),
        workspace_id=user.workspace_id,
    )
    db.add(u)
    commit(db)
    return user_view(u)


def kb_view(db, user, kb):
    shop = db.get(Shop, kb.shop_id)
    return {
        "id": kb.id,
        "name": kb.name,
        "kind": kb.kind,
        "shop_id": kb.shop_id,
        "shop_name": shop.name,
        "shop_code": shop.code,
        "role": membership(db, user, kb.id),
    }


@router.get("/kbs")
def kbs(user=Depends(current_user), db=Depends(get_db)):
    q = accessible_kbs(user).order_by(KnowledgeBase.created_at)
    return [kb_view(db, user, k) for k in db.scalars(q)]


@router.post("/kbs")
def create_kb(data: KB, user=Depends(admin), db=Depends(get_db)):
    q = select(Shop).where(Shop.workspace_id == user.workspace_id)
    if data.shop_id:
        q = q.where(Shop.id == data.shop_id)
    shop = db.scalar(q.order_by(Shop.created_at).limit(1))
    if not shop and data.shop_id:
        raise HTTPException(403, "没有该店铺的访问权限")
    if not shop or not data.name.strip():
        raise HTTPException(422, "请检查店铺和知识库名称")
    kb = KnowledgeBase(shop_id=shop.id, name=data.name.strip(), kind=data.kind)
    db.add(kb)
    commit(db)
    return kb_view(db, user, kb)


@router.get("/kbs/{kb_id}/members")
def members(kb_id: str, user=Depends(current_user), db=Depends(get_db)):
    require_kb(db, user, kb_id, "admin")
    return [
        {"user_id": m.user_id, "username": u.username, "role": m.role}
        for m, u in db.execute(
            select(Member, User)
            .join(User)
            .where(Member.kb_id == kb_id, User.workspace_id == user.workspace_id)
        )
    ]


@router.put("/kbs/{kb_id}/members")
def grant(kb_id: str, data: Grant, user=Depends(admin), db=Depends(get_db)):
    require_kb(db, user, kb_id, "admin")
    u = db.get(User, data.user_id)
    if not u or u.workspace_id != user.workspace_id or u.is_admin:
        raise HTTPException(422, "请选择普通用户")
    m = db.scalar(select(Member).filter_by(kb_id=kb_id, user_id=u.id)) or Member(
        kb_id=kb_id, user_id=u.id
    )
    m.role = data.role
    db.add(m)
    commit(db)
    return {"ok": True}


@router.delete("/kbs/{kb_id}/members/{user_id}")
def revoke(kb_id: str, user_id: str, user=Depends(admin), db=Depends(get_db)):
    require_kb(db, user, kb_id, "admin")
    target = db.get(User, user_id)
    if not target or target.workspace_id != user.workspace_id:
        raise HTTPException(404, "成员不存在")
    m = db.scalar(select(Member).filter_by(kb_id=kb_id, user_id=user_id))
    if m:
        db.delete(m)
        commit(db)
    return {"ok": True}
