"""Checks for existing installations, photo packaging and worker reservation expiry."""

from datetime import timedelta
from pathlib import Path

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app import init_stores
from app.catalog_data import PRODUCTS
from app.db import Base
from app.expire_orders import expire_pending
from app.models import Customer, OrderEvent, ProductVariant, Shop, ShopOrder, utcnow
from app.shop_orders import Checkout, checkout, transition


def test_demo_artwork_is_packaged():
    public = Path(__file__).resolve().parents[2] / "frontend" / "public"
    paths = {p["image"] for p in PRODUCTS}
    assert len(paths) == 30
    for image in paths | {"/store-media/hero.webp"}:
        assert (public / image.lstrip("/")).read_bytes()[8:12] == b"WEBP"


def test_upgrade_and_worker_release_only_expired_unpaid(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'expiry.db'}")
    Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(init_stores, "SessionLocal", factory)
    with factory.begin() as db:
        shop = Shop(code="main", name="demo")
        db.add(shop)
        db.flush()
        user = Customer(shop_id=shop.id, username="buyer", password_hash="unused")
        db.add(user)
    init_stores.main()
    with factory.begin() as db:
        sku = db.scalars(select(ProductVariant)).first()
        sku.stock = 8
    for key in ("expired", "fresh", "paid"):
        with factory() as db:
            order = checkout(
                db,
                user,
                Checkout(
                    items=[{"variant_id": sku.id, "quantity": 1}],
                    use_coupon=False,
                    expected_total=sku.price,
                    from_cart=False,
                    recipient="demo",
                    address="demo",
                    request_key=key,
                ),
            )
            if key == "paid":
                transition(db, shop.id, order["id"], "pay", user.id)
            if key != "fresh":
                db.get(ShopOrder, order["id"]).created_at = utcnow() - timedelta(hours=1)
                db.commit()
    init_stores.main()
    expire_pending(factory)
    expire_pending(factory)
    with factory() as db:
        assert db.get(ProductVariant, sku.id).stock == 6
        assert {o.request_key: o.status for o in db.scalars(select(ShopOrder))} == {
            "expired": "cancelled",
            "fresh": "pending",
            "paid": "paid",
        }
        event = db.scalars(select(OrderEvent).where(OrderEvent.status == "cancelled")).one()
        assert "30 分钟" in event.note
    engine.dispose()
