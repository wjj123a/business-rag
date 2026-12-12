"""End-to-end simulated shopping, authorization and transaction races."""

import secrets
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app import auth, bootstrap, commerce, db, main, shop_orders
from app.config import settings
from app.models import ProductMedia, ShopOrder

S = "/api/store/main"
PASS = "test-customer-123"


def ok(response):
    assert response.is_success, response.text
    return response.json()


def token(response):
    return {"Authorization": "Bearer " + ok(response)["token"]}


def signup(c, name="buyer", path=S):
    return token(c.post(path + "/register", json={"username": name, "password": PASS}))


@pytest.fixture
def shop(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'shop.db'}")

    @event.listens_for(engine, "connect")
    def setup(conn, _):
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA busy_timeout=10000")

    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(db, "SessionLocal", factory)
    monkeypatch.setattr(bootstrap, "SessionLocal", factory)
    monkeypatch.setattr(settings, "data_dir", tmp_path)
    monkeypatch.setattr(settings, "public_url", "")
    monkeypatch.setattr(settings, "s3_endpoint", "")
    monkeypatch.setattr(settings, "jwt_secret", secrets.token_hex(32))
    for module, key in (
        (auth, "attempts"),
        (auth, "registration_attempts"),
        (commerce, "signup_attempts"),
        (commerce, "login_attempts"),
    ):
        monkeypatch.setattr(module, key, defaultdict(deque))
    monkeypatch.setenv("INITIAL_ADMIN_PASSWORD", PASS)
    db.Base.metadata.create_all(engine)
    bootstrap.bootstrap()
    try:
        with TestClient(main.app) as c:
            admin = token(c.post("/api/login", json={"username": "admin", "password": PASS}))
            path = "/api/merchant/" + ok(c.get(S))["id"]
            p, q, *_ = ok(c.get(S + "/products"))
            v = p["variants"][0]
            ok(
                c.patch(
                    path + "/products/" + p["id"],
                    headers=admin,
                    json={"variants": [{"id": v["id"], "price": 19900, "stock": 4}]},
                )
            )
            yield c, admin, path, p, q
    finally:
        engine.dispose()


def basket(p, quantity=1):
    return {
        "items": [{"variant_id": p["variants"][0]["id"], "quantity": quantity}],
        "use_coupon": True,
    }


def checkout(p, **changes):
    return {
        **basket(p),
        "recipient": "测试顾客",
        "address": "模拟收货点",
        "request_key": str(uuid4()),
        "expected_total": 17900,
        "from_cart": False,
        **changes,
    }


def stock(c, p):
    return ok(c.get(S + "/products/" + p["id"]))["variants"][0]["stock"]


def test_detail_only_exposes_current_public_assets_for_that_product(shop):
    c, admin, path, p, q = shop
    endpoint = S + "/products/" + p["id"]
    assert "media" not in p
    assets = ok(c.get(endpoint))["media"]
    assert {m["kind"] for m in assets} == {"image", "video"}
    for asset in assets:
        assert set(asset) == {"id", "product_id", "kind", "caption", "url"}
        assert asset["product_id"] == p["id"]
        assert asset["url"] == S + "/media/" + asset["id"]
        assert c.get(asset["url"]).is_success
    assert not {m["id"] for m in assets} & {
        m["id"] for m in ok(c.get(S + "/products/" + q["id"]))["media"]
    }
    ok(c.patch(path + "/guide/media/" + assets[0]["id"], headers=admin, json={"active": False}))
    assert ok(c.get(endpoint))["media"] == assets[1:]
    assert c.get(assets[0]["url"]).status_code == 404
    with db.SessionLocal.begin() as session:
        session.get(ProductMedia, assets[1]["id"]).object_key = "builtin/missing.webp"
    assert ok(c.get(endpoint))["media"] == []


def test_catalog_seeding_and_customer_validation(shop):
    c, admin, path, p, _ = shop
    listings = ok(c.get(S + "/products"))
    assert len(listings) == 30
    assert {"A1001", "B2001"} <= {x["code"] for x in listings}
    assert len({x["category"] for x in listings}) == 5
    assert all(x["variants"] and x["image"].startswith("/store-media/") for x in listings)
    ok(c.patch(path + "/products/" + p["id"], headers=admin, json={"active": False}))
    bootstrap.bootstrap()
    assert len(ok(c.get(S + "/products"))) == 29
    assert c.get(S + "/products/" + p["id"]).status_code == 404
    old = next(x for x in ok(c.get(path + "/products", headers=admin)) if x["id"] == p["id"])
    assert not old["active"] and old["variants"][0]["stock"] == 4
    assert c.get(S + "/orders").status_code == 401
    assert c.get(S + "/me", headers=admin).status_code == 401
    data = {"username": "顾客", "password": PASS}
    for change in ({"password": "short"}, {"username": "x y"}, {"is_admin": True}):
        assert c.post(S + "/register", json={**data, **change}).status_code == 422
    buyer = signup(c, "顾客")
    assert c.get("/api/me", headers=buyer).status_code == 401
    assert c.get(path + "/orders", headers=buyer).status_code == 401
    again = token(c.post(S + "/login", json=data))
    assert ok(c.get(S + "/me", headers=again))["username"] == "顾客"
    for _ in range(4):
        assert c.post(S + "/register", json=data).status_code == 409
    assert c.post(S + "/register", json=data).status_code == 429
    for _ in range(11):
        assert c.post(S + "/login", json={**data, "password": "wrong"}).status_code == 401
    assert c.post(S + "/login", json=data).status_code == 429


def test_cart_checkout_history_ship_receive(shop):
    c, admin, path, p, q = shop
    buyer = signup(c)
    for product in (p, q):
        ok(c.put(S + "/cart/" + product["variants"][0]["id"], headers=buyer, json={"quantity": 1}))
    assert len(ok(c.get(S + "/cart", headers=buyer))) == 2
    quote = ok(c.post(S + "/quote", headers=buyer, json=basket(p)))
    assert quote == {"subtotal": 19900, "discount": 2000, "total": 17900, "coupon_available": True}
    data = checkout(p, from_cart=True)
    order = ok(c.post(S + "/orders", headers=buyer, json=data))
    assert order["status"] == "pending" and order["total"] == 17900
    assert ok(c.post(S + "/orders", headers=buyer, json=data)) == order
    assert (
        c.post(S + "/orders", headers=buyer, json={**data, "address": "另一个地址"}).status_code
        == 409
    )
    assert stock(c, p) == 3
    assert [x["product"]["id"] for x in ok(c.get(S + "/cart", headers=buyer))] == [q["id"]]
    assert not ok(c.post(S + "/quote", headers=buyer, json=basket(p)))["coupon_available"]
    ok(
        c.patch(
            path + "/products/" + p["id"],
            headers=admin,
            json={"name": "新商品名", "variants": [{"id": p["variants"][0]["id"], "price": 20100}]},
        )
    )
    uri = S + "/orders/" + order["id"]
    ship = path + "/orders/" + order["id"] + "/ship"
    assert c.post(ship, headers=admin).status_code == 409
    assert c.post(uri + "/ship", headers=buyer).status_code == 422
    assert ok(c.post(uri + "/pay", headers=buyer))["status"] == "paid"
    assert c.post(uri + "/receive", headers=buyer).status_code == 409
    assert ok(c.post(ship, headers=admin))["status"] == "shipped"
    assert c.post(uri + "/refund", headers=buyer).status_code == 409
    final = ok(c.post(uri + "/receive", headers=buyer))
    assert final["status"] == "completed"
    assert [e["status"] for e in final["events"]] == ["pending", "paid", "shipped", "completed"]
    assert final["items"][0]["name"] == p["name"] and final["items"][0]["price"] == 19900
    assert ok(c.get(path + "/orders", headers=admin)) == [final]
    assert ok(c.get(uri, headers=buyer)) == final


def test_cancel_and_refund_only_return_stock_once(shop):
    c, admin, path, p, _ = shop
    buyer = signup(c)
    for action, target in (("cancel", "cancelled"), ("refund", "refunded")):
        order = ok(c.post(S + "/orders", headers=buyer, json=checkout(p)))
        assert stock(c, p) == 3
        uri = S + "/orders/" + order["id"]
        if action == "refund":
            ok(c.post(uri + "/pay", headers=buyer))
        ok(c.patch(path + "/products/" + p["id"], headers=admin, json={"active": False}))
        end = ok(c.post(uri + "/" + action, headers=buyer))
        assert end["status"] == target
        assert ok(c.post(uri + "/" + action, headers=buyer)) == end
        assert c.post(uri + "/pay", headers=buyer).status_code == 409
        ok(c.patch(path + "/products/" + p["id"], headers=admin, json={"active": True}))
        assert stock(c, p) == 4
        assert ok(c.post(S + "/quote", headers=buyer, json=basket(p)))["coupon_available"]


def test_validation_and_checkout_rollback(shop):
    c, admin, path, p, q = shop
    buyer = signup(c)
    vid = p["variants"][0]["id"]
    url = path + "/products/" + p["id"]
    cart = S + "/cart/" + vid
    ok(c.put(cart, headers=buyer, json={"quantity": 2}))
    for data in (
        checkout(p, from_cart=True),
        checkout(p, expected_total=1),
        checkout(p, items=basket(p)["items"] + basket(q, 20)["items"]),
    ):
        assert c.post(S + "/orders", headers=buyer, json=data).status_code == 409
    for items in (
        [],
        basket(p)["items"] * 2,
        basket(p, 0)["items"],
        basket(p, True)["items"],
        [{"variant_id": vid, "price": 1, "quantity": 1}],
    ):
        assert (
            c.post(S + "/orders", headers=buyer, json=checkout(p, items=items)).status_code == 422
        )
    assert stock(c, p) == 4 and not ok(c.get(S + "/orders", headers=buyer))
    assert (
        c.patch(
            url,
            headers=admin,
            json={"active": False, "variants": [{"id": vid, "stock": 77, "expected_stock": 3}]},
        ).status_code
        == 409
    )
    assert stock(c, p) == 4
    assert (
        c.patch(
            url, headers=admin, json={"variants": [{"id": q["variants"][0]["id"], "price": 1}]}
        ).status_code
        == 422
    )
    ok(c.patch(url, headers=admin, json={"active": False}))
    assert c.put(cart, headers=buyer, json={"quantity": 1}).status_code == 409
    assert c.post(S + "/orders", headers=buyer, json=checkout(p)).status_code == 409
    assert not ok(c.get(S + "/cart", headers=buyer))[0]["product"]["active"]
    assert ok(c.put(cart, headers=buyer, json={"quantity": 0})) == []


def test_workspace_order_and_sku_isolation(shop):
    c, admin, path, p, _ = shop
    buyer = signup(c)
    second = signup(c, "someone")
    order = ok(c.post(S + "/orders", headers=buyer, json=checkout(p)))
    uri = "/orders/" + order["id"]
    assert ok(c.get(S + "/orders", headers=second)) == []
    assert c.get(S + uri, headers=second).status_code == 404
    assert c.post(S + uri + "/pay", headers=second).status_code == 404
    other = token(c.post("/api/register", json={"username": "other-shop", "password": PASS}))
    main_kb = ok(c.post("/api/kbs", headers=admin, json={"name": "main catalog"}))
    assert main_kb["shop_code"] == "main"
    assert main_kb["shop_name"] == ok(c.get(S))["name"]
    other_kb = ok(c.get("/api/kbs", headers=other))[0]
    other_path = "/api/merchant/" + other_kb["shop_id"]
    other_store = "/api/store/" + other_kb["shop_code"]
    assert ok(c.get(other_store)) == ok(c.get(other_path, headers=other))
    assert ok(c.get(other_path + "/orders", headers=other)) == []
    assert [o["id"] for o in ok(c.get(path + "/orders", headers=admin))] == [order["id"]]
    assert len(ok(c.get(other_store + "/products"))) == 30
    assert c.get(other_store + "/me", headers=buyer).status_code == 401
    assert c.get(other_store + "/products/" + p["id"]).status_code == 404
    for item in ok(c.get(S + "/products/" + p["id"]))["media"]:
        assert c.get(other_store + "/media/" + item["id"]).status_code == 404
    another = signup(c, path=other_store)
    assert c.post(other_store + "/orders", headers=another, json=checkout(p)).status_code == 404
    assert (
        c.put(
            other_store + "/cart/" + p["variants"][0]["id"], headers=another, json={"quantity": 1}
        ).status_code
        == 404
    )
    assert c.get(path + "/orders", headers=other).status_code == 403
    assert c.get(other_path + "/products", headers=admin).status_code == 403
    assert c.post(other_path + uri + "/ship", headers=other).status_code == 404
    assert (
        c.patch(
            other_path + "/products/" + p["id"], headers=other, json={"active": False}
        ).status_code
        == 404
    )
    member = {"username": "staff", "password": PASS}
    ok(c.post("/api/users", headers=admin, json=member))
    staff = token(c.post("/api/login", json=member))
    assert c.get(path + "/orders", headers=staff).status_code == 403


def test_expired_payment_is_rejected_before_background_cleanup(shop):
    c, _, _, p, _ = shop
    buyer = signup(c)
    order = ok(c.post(S + "/orders", headers=buyer, json=checkout(p)))
    with db.SessionLocal.begin() as session:
        session.get(ShopOrder, order["id"]).created_at -= shop_orders.PAYMENT_WINDOW
    uri = S + "/orders/" + order["id"]
    expired = c.post(uri + "/pay", headers=buyer)
    assert expired.status_code == 409 and "30" in expired.json()["detail"]
    assert ok(c.get(uri, headers=buyer))["status"] == "pending"
    assert ok(c.post(uri + "/cancel", headers=buyer))["status"] == "cancelled"
    assert stock(c, p) == 4


def race(fn, a, b):
    sync = Barrier(2)

    def send(x):
        sync.wait(timeout=10)
        return fn(x)

    with ThreadPoolExecutor(max_workers=2) as pool:
        return list(pool.map(send, (a, b)))


def test_simultaneous_different_requests_cannot_both_use_first_order_discount(shop):
    c, _, _, p, _ = shop
    buyer = signup(c)
    a, b = race(
        lambda body: c.post(S + "/orders", headers=buyer, json=body),
        checkout(p),
        checkout(p),
    )
    assert sum(r.is_success for r in (a, b)) == 1 and 409 in (a.status_code, b.status_code)
    assert stock(c, p) == 3
    assert len(ok(c.get(S + "/orders", headers=buyer))) == 1


def test_concurrent_checkout_retries_and_last_unit(shop):
    c, admin, path, p, _ = shop
    buyer = signup(c)
    another = signup(c, "other")
    vid = p["variants"][0]["id"]
    ok(
        c.patch(
            path + "/products/" + p["id"],
            headers=admin,
            json={"variants": [{"id": vid, "stock": 1}]},
        )
    )
    data = checkout(p)

    def buy(who):
        return c.post(S + "/orders", headers=who, json=data)

    a, b = race(buy, buyer, buyer)
    assert ok(a) == ok(b)
    assert stock(c, p) == 0
    cancel = S + "/orders/" + ok(a)["id"] + "/cancel"
    a, b = race(lambda who: c.post(cancel, headers=who), buyer, buyer)
    assert ok(a) == ok(b) and stock(c, p) == 1
    data = checkout(p)
    a, b = race(buy, buyer, another)
    assert sum(r.is_success for r in (a, b)) == 1 and 409 in (a.status_code, b.status_code)
    assert stock(c, p) == 0
