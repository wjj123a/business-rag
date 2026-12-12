"""Backfill the demo catalog after upgrading existing installations to 0004."""

from sqlalchemy import select

from .commerce import seed_catalog
from .db import SessionLocal
from .models import Shop
from .tickets import backfill


def main():
    with SessionLocal() as db:
        ids = db.scalars(select(Shop.id).order_by(Shop.id)).all()
    for shop_id in ids:
        with SessionLocal.begin() as db:
            seed_catalog(db, db.get(Shop, shop_id))
    with SessionLocal.begin() as db:
        print(f"已同步 {backfill(db)} 条历史人工留言")
    print(f"已检查 {len(ids)} 家店铺的示例商品")


if __name__ == "__main__":
    main()
