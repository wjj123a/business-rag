"""HTTP boundary for a shop's public catalog, customer sessions and merchant tools."""

from collections import defaultdict, deque
from datetime import UTC, datetime, timedelta
from typing import Literal

import jwt
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import ConfigDict, Field, model_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from . import auth, return_data
from . import shop_orders as orders
from .db import get_db
from .models import CartItem, Customer, Product, ProductVariant, Shop

router = APIRouter()
store = APIRouter(prefix="/store/{code}")
merchant = APIRouter(prefix="/merchant/{shop_id}")
signup_attempts = defaultdict(deque)
login_attempts = defaultdict(deque)


def seed_catalog(db, shop):
    """Only insert missing styles. The caller owns the transaction."""
    from .catalog_data import PRODUCTS
    from .guide_seed import seed_guide

    db.flush()
    orders.lock_one(db, Shop, Shop.id == shop.id)
    existing = set(db.scalars(select(Product.code).where(Product.shop_id == shop.id)))
    for data in PRODUCTS:
        if data["code"] in existing:
            continue
        product = Product(shop_id=shop.id, **{k: v for k, v in data.items() if k != "variants"})
        db.add(product)
        db.flush()
        db.add_all(ProductVariant(product_id=product.id, **v) for v in data["variants"])
    db.flush()
    seed_guide(db, shop)


def public_shop(code: str, db=Depends(get_db)):
    shop = db.scalar(select(Shop).where(Shop.code == code))
    if not shop:
        raise HTTPException(404, "店铺不存在")
    return shop


def managed_shop(shop_id: str, user=Depends(auth.admin), db=Depends(get_db)):
    shop = db.get(Shop, shop_id)
    if not shop or shop.workspace_id != user.workspace_id:
        raise HTTPException(403, "没有该店铺的管理权限")
    return shop


@store.get("")
def storefront(shop=Depends(public_shop)):
    return {
        "id": shop.id,
        "code": shop.code,
        "name": shop.name,
    }


@merchant.get("")
def shop_info(shop=Depends(managed_shop)):
    return {"id": shop.id, "code": shop.code, "name": shop.name}


class Credentials(auth.Login):
    model_config = ConfigDict(extra="forbid")
    password: str = Field(min_length=1, max_length=128)


class Signup(Credentials):
    password: str = Field(min_length=8, max_length=128, pattern=r"\S")


def customer_view(user):
    return {"id": user.id, "username": user.username}


def customer_session(user):
    token = jwt.encode(
        {
            "sub": user.id,
            "shop": user.shop_id,
            "aud": "store",
            "exp": datetime.now(UTC) + timedelta(hours=8),
        },
        auth.secret(),
        algorithm="HS256",
    )
    return {"token": token, "user": customer_view(user)}


def customer(
    shop=Depends(public_shop),
    cred: HTTPAuthorizationCredentials | None = Depends(auth.bearer),
    db=Depends(get_db),
):
    if not cred:
        raise HTTPException(401, "请先登录商城")
    try:
        claims = jwt.decode(
            cred.credentials,
            auth.secret(),
            algorithms=["HS256"],
            audience="store",
            options={"require": ["exp", "sub", "aud", "shop"]},
        )
    except (jwt.InvalidTokenError, TypeError):
        raise HTTPException(401, "请重新登录商城") from None
    user = db.get(Customer, claims["sub"])
    if not user or user.shop_id != shop.id or claims["shop"] != shop.id:
        raise HTTPException(401, "请使用该店铺的顾客账号登录")
    return user


@store.post("/register", status_code=201)
def register(data: Signup, request: Request, shop=Depends(public_shop), db=Depends(get_db)):
    auth.limit_attempts(request, signup_attempts, 5, 600)
    user = Customer(
        shop_id=shop.id, username=data.username, password_hash=auth.hasher.hash(data.password)
    )
    db.add(user)
    try:
        db.flush()
        result = customer_session(user)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "该用户名已在本店注册") from exc
    return result


@store.post("/login")
def login(data: Credentials, request: Request, shop=Depends(public_shop), db=Depends(get_db)):
    auth.limit_attempts(request, login_attempts, 12, 60)
    user = db.scalar(select(Customer).filter_by(shop_id=shop.id, username=data.username))
    try:
        ok = user and auth.hasher.verify(user.password_hash, data.password)
    except (VerificationError, InvalidHashError):
        ok = False
    if not ok:
        raise HTTPException(401, "用户名或密码错误")
    return customer_session(user)


@store.get("/me")
def me(user=Depends(customer)):
    return customer_view(user)


def catalog(db, shop_id, *, active_only=True, ids=None):
    query = select(Product, ProductVariant).join(ProductVariant).where(Product.shop_id == shop_id)
    if active_only:
        query = query.where(Product.active)
    if ids is not None:
        query = query.where(Product.id.in_(ids))
    result = {}
    for p, v in db.execute(
        query.order_by(Product.image, Product.code, ProductVariant.created_at, ProductVariant.sku)
    ):
        product = result.setdefault(
            p.id,
            {
                "id": p.id,
                "code": p.code,
                "name": p.name,
                "category": p.category,
                "description": p.description,
                "image": p.image,
                "active": p.active,
                "variants": [],
            },
        )
        product["variants"].append(
            {"id": v.id, "sku": v.sku, "label": v.label, "price": v.price, "stock": v.stock}
        )
    return result


@store.get("/products")
def products(shop=Depends(public_shop), db=Depends(get_db)):
    return list(catalog(db, shop.id).values())


@store.get("/products/{product_id}")
def product(product_id: str, shop=Depends(public_shop), db=Depends(get_db)):
    from .guide_admin import published_media

    result = catalog(db, shop.id, ids=[product_id]).get(product_id)
    if not result:
        raise HTTPException(404, "商品不存在或已下架")
    result["media"] = [item for item, _ in published_media(db, shop, [product_id])]
    return result


@merchant.get("/products")
def merchant_products(shop=Depends(managed_shop), db=Depends(get_db)):
    return list(catalog(db, shop.id, active_only=False).values())


class VariantEdit(orders.Input):
    id: str = Field(min_length=1, max_length=64)
    price: int | None = Field(None, ge=1, le=100_000_000)
    stock: int | None = Field(None, ge=0, le=1_000_000)
    expected_stock: int | None = Field(None, ge=0)


class ProductEdit(orders.Input):
    name: str | None = Field(None, min_length=1, max_length=100)
    description: str | None = Field(None, min_length=1, max_length=2000)
    active: bool | None = None
    variants: list[VariantEdit] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def unique_edits(self):
        if len({v.id for v in self.variants}) != len(self.variants):
            raise ValueError("规格重复")
        return self


@merchant.patch("/products/{product_id}")
def update_product(
    product_id: str, data: ProductEdit, shop=Depends(managed_shop), db=Depends(get_db)
):
    p = orders.lock_one(db, Product, Product.id == product_id, Product.shop_id == shop.id)
    for key in ("name", "description", "active"):
        value = getattr(data, key)
        if value is not None:
            setattr(p, key, value)
    variants = {v.id: v for v in db.scalars(select(ProductVariant).filter_by(product_id=p.id))}
    for edit in data.variants:
        v = variants.get(edit.id)
        if not v:
            raise HTTPException(422, "该规格不属于当前商品")
        if edit.price is not None:
            v.price = edit.price
        if edit.stock is not None:
            if edit.expected_stock is not None and v.stock != edit.expected_stock:
                raise HTTPException(409, "库存已变化，请刷新后再调整")
            return_data.move(db, shop.id, v, edit.stock - v.stock, "merchant_adjustment")
    result = catalog(db, shop.id, active_only=False, ids=[p.id])[p.id]
    db.commit()
    return result


class Quantity(orders.Input):
    quantity: int = Field(ge=0, le=20)


def cart_lines(db, user):
    lines = db.execute(
        select(CartItem, Product.id)
        .join(ProductVariant, CartItem.variant_id == ProductVariant.id)
        .join(Product, Product.id == ProductVariant.product_id)
        .where(CartItem.customer_id == user.id, Product.shop_id == user.shop_id)
        .order_by(CartItem.created_at.desc())
    ).all()
    listings = catalog(db, user.shop_id, active_only=False, ids=[pid for _, pid in lines])
    return [
        {"product": listings[pid], "variant_id": line.variant_id, "quantity": line.quantity}
        for line, pid in lines
    ]


@store.get("/cart")
def cart(user=Depends(customer), db=Depends(get_db)):
    return cart_lines(db, user)


@store.put("/cart/{variant_id}")
def update_cart(variant_id: str, data: Quantity, user=Depends(customer), db=Depends(get_db)):
    orders.set_cart_quantity(db, user, variant_id, data.quantity)
    result = cart_lines(db, user)
    db.commit()
    return result


@store.post("/quote")
def quote(data: orders.Quote, user=Depends(customer), db=Depends(get_db)):
    amounts, _ = orders.price_basket(db, user, data)
    return amounts


@store.post("/orders")
def checkout(data: orders.Checkout, user=Depends(customer), db=Depends(get_db)):
    return orders.checkout(db, user, data)


@store.get("/orders")
def my_orders(user=Depends(customer), db=Depends(get_db)):
    return orders.list_orders(db, user.shop_id, user.id)


@store.get("/orders/{order_id}")
def my_order(order_id: str, user=Depends(customer), db=Depends(get_db)):
    return orders.one_order(db, user.shop_id, order_id, user.id)


@store.post("/orders/{order_id}/{action}")
def change_order(
    order_id: str,
    action: Literal["pay", "cancel", "refund", "receive"],
    case_id: str | None = None,
    user=Depends(customer),
    db=Depends(get_db),
):
    return orders.transition(db, user.shop_id, order_id, action, user.id, case_id=case_id)


@merchant.get("/orders")
def merchant_orders(shop=Depends(managed_shop), db=Depends(get_db)):
    return orders.list_orders(db, shop.id)


@merchant.post("/orders/{order_id}/ship")
def ship(order_id: str, shop=Depends(managed_shop), db=Depends(get_db)):
    return orders.transition(db, shop.id, order_id, "ship")


router.include_router(store)
router.include_router(merchant)
