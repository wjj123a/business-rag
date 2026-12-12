"""Merchant reporting boundaries, reconciliation, and redaction."""

import secrets
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker
from test_commerce import S, checkout, ok, signup

from app import auth, commerce, db, main, merchant_overview
from app.config import settings
from app.models import (
    Customer,
    CustomerSession,
    CustomerTurn,
    OrderEvent,
    OrderItem,
    Product,
    ProductVariant,
    Shop,
    ShopOrder,
    Ticket,
    User,
)

pytest_plugins = ["test_commerce"]

ROOT = "/api/merchant/a/overview"
RANGE = {"start": "2026-12-11", "end": "2026-12-12"}
START = datetime(2026, 12, 10, 16)
D = timedelta(days=1)
EPS = timedelta(microseconds=1)


def bearer(response):
    return {"Authorization": "Bearer " + response["token"]}


@pytest.fixture
def dashboard(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'metrics.db'}")

    @event.listens_for(engine, "connect")
    def configure(conn, _):
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("PRAGMA journal_mode=WAL")

    db.Base.metadata.create_all(engine)
    factory = sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr(db, "SessionLocal", factory)
    monkeypatch.setattr(settings, "public_url", "")
    monkeypatch.setattr(settings, "jwt_secret", secrets.token_hex(32))
    monkeypatch.setattr(merchant_overview, "utcnow", lambda: START + 2 * D)
    with factory.begin() as conn:
        admin = User(username="merchant", workspace_id="ours", is_admin=True)
        member = User(username="member", workspace_id="ours", is_admin=False)
        conn.add_all([admin, member])
        for code in ("a", "b", "foreign"):
            conn.add(
                Shop(
                    id=code,
                    code=code,
                    name=code,
                    workspace_id="other" if code == "foreign" else "ours",
                )
            )
        conn.flush()
        for shop in ("a", "b"):
            conn.add(Customer(id=shop, shop_id=shop, username="PRIVATE_USER", password_hash=""))
    with TestClient(main.app) as client:
        client.headers.update(bearer(auth.session_response(admin)))
        yield client, member
    engine.dispose()


def read(client, path=ROOT, **params):
    r = client.get(path, params=params)
    assert r.status_code == 200, r.text
    assert r.headers["Cache-Control"] == "private, no-store"
    assert "PRIVATE" not in r.text
    return r.json()


def product(conn, shop, code, active, stocks):
    conn.add(
        Product(
            id=code,
            shop_id=shop,
            code=code,
            name=code,
            description="demo",
            category="test",
            image="/store-media/01.webp",
            active=active,
        )
    )
    conn.flush()
    for i, stock in enumerate(stocks):
        sku = f"{code}-{i}"
        conn.add(
            ProductVariant(id=sku, product_id=code, sku=sku, label=sku, price=100, stock=stock)
        )
    conn.flush()


def order(conn, oid, created, status, cents, shop="a"):
    conn.add(
        ShopOrder(
            id=oid,
            created_at=created,
            shop_id=shop,
            customer_id=shop,
            request_key=oid,
            request_hash="PRIVATE",
            status=status,
            subtotal=cents + 20,
            discount=20,
            total=cents,
            address="PRIVATE_ADDRESS",
            recipient="PRIVATE_BUYER",
        )
    )
    conn.flush()
    conn.add(OrderEvent(order_id=oid, status=status, note="PRIVATE_NOTE"))


def turns(conn, sid, times, shop="a", guest=True):
    conn.add(
        CustomerSession(
            id=sid,
            shop_id=shop,
            customer_id=None if guest else shop,
            owner_key="PRIVATE",
            title="PRIVATE_TITLE",
        )
    )
    conn.flush()
    for i, (at, mode) in enumerate(times):
        conn.add(
            CustomerTurn(
                session_id=sid,
                shop_id=shop,
                owner_key="PRIVATE",
                request_key=f"{sid}-{i}",
                created_at=at,
                question="PRIVATE_QUESTION",
                answer="PRIVATE_ANSWER",
                mode=mode,
            )
        )


def test_empty_shop_and_date_validation(dashboard):
    client, _ = dashboard
    data = read(client)
    assert data["shop"] == {"id": "a", "code": "a", "name": "a"}
    assert data["start"] == "2026-12-07" and data["end"] == "2026-12-13"
    assert datetime.fromisoformat(data["updated_at"]) == (START + 2 * D).replace(tzinfo=UTC)
    assert len(data["trend"]) == 7
    assert data["recent"] == []
    assert data["tasks"] == {"paid": 0, "open": 0, "sold": 0}
    assert data["orders"] == data["sales_cents"] == data["sessions"] == 0
    assert read(client, ROOT + "/sessions") == {"total": 0, "items": []}
    assert len(read(client, start="2026-09-15", end="2026-12-13")["trend"]) == 90
    for path in (ROOT, ROOT + "/sessions"):
        for invalid in (
            {"start": "2026-12-12"},
            {"end": "2026-12-12"},
            {"start": "2026-09-14", "end": "2026-12-13"},
            {"start": "2026-12-13", "end": "2026-12-12"},
            {"start": "2026-12-11", "end": "2026-12-14"},
            {"start": "2026-11-31", "end": "2026-12-12"},
            {"start": "20261211", "end": "2026-12-12"},
            {"start": "0001-01-01", "end": "0001-01-01"},
        ):
            assert client.get(path, params=invalid).status_code == 422
    assert client.get(ROOT + "/sessions?page=0").status_code == 422


def test_workspaces_and_customer_tokens(dashboard):
    client, member = dashboard
    with db.SessionLocal() as conn:
        guest = bearer(commerce.customer_session(conn.get(Customer, "a")))
    for path in (ROOT, ROOT + "/sessions"):
        assert client.get(path.replace("/a/", "/foreign/")).status_code == 403
        assert client.get(path.replace("/a/", "/missing/")).status_code == 403
        assert client.get(path, headers=bearer(auth.session_response(member))).status_code == 403
        assert client.get(path, headers=guest).status_code == 401
    client.headers.pop("authorization")
    for path in (ROOT, ROOT + "/sessions"):
        assert client.get(path).status_code == 401


def test_orders_money_midnight_tasks_and_drill_down(dashboard):
    client, _ = dashboard
    with db.SessionLocal.begin() as conn:
        product(conn, "a", "sold", True, [0, 0])
        product(conn, "a", "partial", True, [0, 1])
        product(conn, "a", "hidden", False, [0])
        product(conn, "b", "elsewhere", True, [0])
        for shop, status in (("a", "open"), ("a", "active"), ("b", "open")):
            conn.add(
                Ticket(
                    shop_id=shop,
                    owner_key="PRIVATE",
                    kind="unknown",
                    question="PRIVATE",
                    status=status,
                    created_at=START - D,
                )
            )
        order(conn, "before", START - EPS, "paid", 777)
        order(conn, "first", START, "paid", 101)
        order(conn, "pending", START + EPS, "pending", 112)
        order(conn, "unpaid", START + D - EPS, "cancelled", 133)
        order(conn, "returned", START + D, "refunded", 159)
        order(conn, "shipped", START + D + EPS, "shipped", 127)
        order(conn, "last", START + 2 * D - EPS, "completed", 333)
        order(conn, "later", START + 2 * D, "completed", 7300)
        order(conn, "other", START, "paid", 6666, "b")
        for i in (0, 1):
            conn.add(
                OrderItem(
                    id=str(i),
                    order_id="last",
                    variant_id=f"partial-{i}",
                    created_at=START + D,
                    name=f"item-{i}",
                    image=f"/store-media/0{i}.webp",
                    price=100,
                    quantity=i + 1,
                    sku=f"sku-{i}",
                    label="test",
                )
            )
    data = read(client, **RANGE)
    assert data["orders"] == 6
    assert data["paid_orders"] == 3 and data["sales_cents"] == 561
    assert data["refunded_orders"] == 1 and data["refund_cents"] == 159
    assert data["tasks"] == {"paid": 2, "open": 1, "sold": 1}
    assert data["trend"] == [
        {"date": "2026-12-11", "sales_cents": 101, "refund_cents": 0, "orders": 3, "sessions": 0},
        {"date": "2026-12-12", "sales_cents": 460, "refund_cents": 159, "orders": 3, "sessions": 0},
    ]
    assert [r["id"] for r in data["recent"]] == ["last", "shipped", "returned", "unpaid", "pending"]
    recent = data["recent"][0]
    stamp = recent.pop("created_at")
    assert datetime.fromisoformat(stamp) == (START + 2 * D - EPS).replace(tzinfo=UTC)
    assert recent == {
        "id": "last",
        "status": "completed",
        "total": 333,
        "item_name": "item-0",
        "image": "/store-media/00.webp",
        "quantity": 3,
    }
    # A later refund must be reflected on the day the order was created.
    with db.SessionLocal.begin() as conn:
        conn.get(ShopOrder, "first").status = "refunded"
    after = read(client, start="2026-12-11", end="2026-12-11")
    assert after["refund_cents"] == 101 and after["sales_cents"] == 0
    assert after["trend"][0]["refund_cents"] == 101
    assert after["tasks"]["paid"] == 1
    assert read(client, ROOT.replace("/a/", "/b/"), **RANGE)["sales_cents"] == 6666


def test_active_sessions_are_distinct_scoped_and_pageable_without_private_data(dashboard):
    client, _ = dashboard
    with db.SessionLocal.begin() as conn:
        turns(conn, "empty", [])
        turns(conn, "waiting", [(START, "pending")])
        turns(conn, "before", [(START - EPS, "model")])
        turns(conn, "after", [(START + 2 * D, "model")])
        turns(conn, "other", [(START, "agent")], shop="b")
        turns(
            conn,
            "customer",
            [
                (START - EPS, "model"),
                (START, "agent"),
                (START + D - EPS, "fallback"),
                (START + D, "withdrawn"),
                (START + D + EPS, "pending"),
                (START + 2 * D, "unknown"),
            ],
            guest=False,
        )
        for i in range(10):
            turns(conn, f"guest{i}", [(START, "unknown")])
    data = read(client, **RANGE)
    assert data["sessions"] == 11
    assert [row["sessions"] for row in data["trend"]] == [11, 1]
    a, b, empty = [read(client, ROOT + "/sessions", **RANGE, page=i) for i in (1, 2, 3)]
    assert a["total"] == b["total"] == empty["total"] == 11
    assert [len(page["items"]) for page in (a, b, empty)] == [10, 1, 0]
    items = a["items"] + b["items"]
    assert [row["id"] for row in items] == ["customer", *(f"guest{i}" for i in range(10))]
    last = items[0].pop("last_at")
    assert datetime.fromisoformat(last) == (START + D).replace(tzinfo=UTC)
    assert items[0] == {"id": "customer", "turns": 3, "guest": False}
    assert all(i["guest"] and i["turns"] == 1 for i in items[1:])
    single = read(client, ROOT + "/sessions", start="2026-12-12", end="2026-12-12")
    assert single["total"] == 1 and single["items"][0]["turns"] == 1


def test_checkout_payment_and_refund_reconcile_with_order_list(shop):
    client, admin, path, p, _ = shop
    buyer = signup(client)
    purchase = ok(client.post(S + "/orders", headers=buyer, json=checkout(p)))
    uri = S + "/orders/" + purchase["id"]
    for action, status in [(None, "pending"), ("pay", "paid"), ("refund", "refunded")]:
        if action:
            ok(client.post(uri + "/" + action, headers=buyer))
        metrics = ok(client.get(path + "/overview", headers=admin))
        orders = ok(client.get(path + "/orders", headers=admin))
        assert metrics["orders"] == len(orders) == 1
        assert metrics["tasks"]["paid"] == int(status == "paid")
        assert metrics["sales_cents"] == (purchase["total"] if status == "paid" else 0)
        assert metrics["refund_cents"] == (purchase["total"] if status == "refunded" else 0)
        assert metrics["recent"][0]["id"] == orders[0]["id"] == purchase["id"]
        assert metrics["recent"][0]["status"] == orders[0]["status"] == status
        assert metrics["recent"][0]["item_name"] == orders[0]["items"][0]["name"]


def test_refund_during_an_overview_does_not_split_the_snapshot(dashboard):
    client, _ = dashboard
    with db.SessionLocal.begin() as conn:
        order(conn, "changing", START, "paid", 123)
        engine = conn.get_bind()

    def refund_after_aggregate(_, cursor, statement, *args):
        if "sum(shop_order.total)" in statement.lower():
            with db.SessionLocal.begin() as writer:
                writer.get(ShopOrder, "changing").status = "refunded"

    event.listen(engine, "after_cursor_execute", refund_after_aggregate)
    try:
        result = read(client, **RANGE)
    finally:
        event.remove(engine, "after_cursor_execute", refund_after_aggregate)
    assert result["sales_cents"] == 123
    assert result["tasks"]["paid"] == 1
    assert result["recent"][0]["status"] == "paid"
    assert read(client, **RANGE)["refund_cents"] == 123
