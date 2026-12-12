"""Simulated after-sales from order to ticket closure and inventory settlement."""

from types import SimpleNamespace
from uuid import uuid4

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from test_commerce import PASS, S, checkout, ok, race, signup, stock, token

from app import agent_policy, agent_trade, db, tickets
from app.models import ShopOrder, Ticket, TicketMessage
from app.return_models import RefundRecord, ReturnCase, StockMovement

pytest_plugins = ["test_commerce"]


def ship(shop):
    c, admin, path, p, _ = shop
    user = signup(c)
    order = ok(c.post(S + "/orders", headers=user, json=checkout(p)))
    oid = order["id"]
    ok(c.post(f"{S}/orders/{oid}/pay", headers=user))
    ok(c.post(f"{path}/orders/{oid}/ship", headers=admin))
    return user, oid


def application(kind="return"):
    return {"kind": kind, "reason": "收到后发现外包装破损", "request_key": str(uuid4())}


def request(c, user, oid, data):
    return c.post(f"{S}/orders/{oid}/returns", headers=user, json=data)


def step(c, actor, path, case, action, **extra):
    return c.post(f"{path}/returns/{case['id']}", headers=actor, json={"action": action, **extra})


def returned(shop, user, case):
    c, admin, path, _, _ = shop
    assert ok(step(c, admin, path, case, "approve"))["status"] == "approved"
    assert ok(step(c, user, S, case, "send"))["status"] == "returned"


def test_return_refunds_paid_amount_once_and_closes_ticket(shop):
    c, admin, path, p, _ = shop
    user, oid = ship(shop)
    data = application()
    a, b = race(lambda body: request(c, user, oid, body), data, data)
    case = ok(a)
    assert case == ok(b) and case["amount"] == 17900
    assert case["items"][0]["sku"] == p["variants"][0]["sku"]
    assert request(c, user, oid, application()).status_code == 409
    assert request(c, user, oid, dict(data, kind="exchange")).status_code == 409
    assert step(c, admin, path, case, "complete").status_code == 409
    returned(shop, user, case)
    assert c.post(f"{S}/orders/{oid}/receive", headers=user).status_code == 409
    assert step(c, user, S, case, "cancel").status_code == 409
    assert stock(c, p) == 3
    ok(
        c.patch(
            path + "/products/" + p["id"],
            headers=admin,
            json={"variants": [{"id": p["variants"][0]["id"], "price": 99900}]},
        )
    )
    a, b = race(lambda actor: step(c, actor, path, case, "complete"), admin, admin)
    assert ok(a) == ok(b) and ok(a)["status"] == "completed"
    assert stock(c, p) == 4
    result = ok(c.get(f"{S}/orders/{oid}", headers=user))
    assert result["status"] == "refunded" and result["after_sale"] == ok(a)
    assert request(c, user, oid, application()).status_code == 409
    assert ok(request(c, user, oid, data)) == ok(a)
    with db.SessionLocal() as session:
        ticket = session.get(Ticket, case["ticket_id"])
        assert ticket.status == "resolved" and ticket.assignee_id
        assert tickets.views(session, [ticket])[0]["after_sale"] == result["after_sale"]
        assert session.scalars(select(RefundRecord)).one().amount == 17900
        moves = session.scalars(select(StockMovement).filter_by(order_id=oid)).all()
        assert {(m.reason, m.delta, m.balance) for m in moves} == {
            ("checkout", -1, 3),
            ("return_in", 1, 4),
        }
        msgs = session.scalars(select(TicketMessage).filter_by(ticket_id=ticket.id)).all()
        assert sum("179.00" in m.text for m in msgs) == 1


def test_exchange_rechecks_stock_and_invalidates_prior_receipt_preview(shop):
    c, admin, path, p, _ = shop
    user, oid = ship(shop)
    with db.SessionLocal() as session:
        order = session.get(ShopOrder, oid)
        who = SimpleNamespace(shop=order.shop_id, customer=order.customer_id)
        old = agent_trade.order_preview(session, order, "receive").preview
    case = ok(request(c, user, oid, application("exchange")))
    assert case["amount"] == 0
    returned(shop, user, case)

    def adjust(qty):
        ok(
            c.patch(
                path + "/products/" + p["id"],
                headers=admin,
                json={"variants": [{"id": p["variants"][0]["id"], "stock": qty}]},
            )
        )

    adjust(0)
    assert step(c, admin, path, case, "complete").status_code == 409
    with db.SessionLocal() as session:
        assert session.get(ReturnCase, case["id"]).status == "returned"
        assert "待商家验收" in agent_trade.refund_eligibility(session, who, {"order_id": oid}).text
        assert not session.scalar(select(StockMovement).filter_by(case_id=case["id"]))
    adjust(3)
    assert ok(step(c, admin, path, case, "complete"))["status"] == "completed"
    assert stock(c, p) == 3
    with db.SessionLocal() as session:
        with pytest.raises(HTTPException):
            agent_trade.execute(session, who, "confirm_receipt", old)
        moves = session.scalars(select(StockMovement).filter_by(case_id=case["id"])).all()
        assert sorted(m.delta for m in moves) == [-1, 1]
        assert not session.scalar(select(RefundRecord))
    assert c.post(f"{S}/orders/{oid}/receive", headers=user).status_code == 409
    ok(c.post(f"{S}/orders/{oid}/receive", params={"case_id": case["id"]}, headers=user))
    again = ok(request(c, user, oid, application()))
    assert again["id"] != case["id"]
    assert ok(step(c, user, S, again, "cancel"))["status"] == "cancelled"
    assert ok(c.get(f"{S}/orders/{oid}", headers=user))["status"] == "completed"


def test_owner_scope_rejection_and_privacy(shop):
    c, admin, path, p, _ = shop
    user, oid = ship(shop)
    outsider = signup(c, "someone")
    assert request(c, outsider, oid, application()).status_code == 404
    assert request(c, user, oid, dict(application(), amount=1)).status_code == 422
    assert request(c, user, oid, dict(application(), reason="电话 13812345678")).status_code == 422
    case = ok(request(c, user, oid, application()))
    assert step(c, outsider, S, case, "cancel").status_code == 404
    assert step(c, user, S, case, "complete").status_code == 422
    assert step(c, user, path, case, "approve").status_code == 401
    other = token(c.post("/api/register", json={"username": "another-shop", "password": PASS}))
    other_id = ok(c.get("/api/kbs", headers=other))[0]["shop_id"]
    assert step(c, other, path, case, "approve").status_code == 403
    assert step(c, other, "/api/merchant/" + other_id, case, "approve").status_code == 404
    assert step(c, admin, path, case, "reject").status_code == 422
    assert ok(step(c, admin, path, case, "reject", note="请补充说明"))["status"] == "rejected"
    case = ok(request(c, user, oid, application("exchange")))
    returned(shop, user, case)
    assert (
        step(c, admin, path, case, "reject", note="缺货", expected_status="requested").status_code
        == 409
    )
    assert (
        ok(step(c, admin, path, case, "reject", note="缺货", expected_status="returned"))["status"]
        == "rejected"
    )
    assert stock(c, p) == 3
    with db.SessionLocal() as session:
        assert not session.scalar(select(RefundRecord))


def test_after_sale_questions_and_general_policy_routes():
    for q in ("这单换货到哪了", "我的售后进度", "这笔订单退货审核了吗"):
        assert agent_policy.should_handle(q)
        assert "refund_eligibility" in [c.name for c in agent_policy.local_calls(q, {})]
    for q in ("七天无理由退货有哪些条件", "换货怎么办"):
        assert not agent_policy.should_handle(q)


def test_ticket_failure_rolls_back_multi_item_refund(shop, monkeypatch):
    c, admin, path, p, q = shop
    user = signup(c)
    before = [stock(c, p), stock(c, q)]
    items = [{"variant_id": doc["variants"][0]["id"], "quantity": 2} for doc in (p, q)]
    quote = ok(c.post(S + "/quote", headers=user, json={"items": items, "use_coupon": True}))
    data = checkout(p, items=items, expected_total=quote["total"])
    oid = ok(c.post(S + "/orders", headers=user, json=data))["id"]
    ok(c.post(f"{S}/orders/{oid}/pay", headers=user))
    ok(c.post(f"{path}/orders/{oid}/ship", headers=admin))
    case = ok(request(c, user, oid, application()))
    assert len(case["items"]) == 2
    returned(shop, user, case)

    def unavailable(*args, **kwargs):
        args[0].flush()
        raise HTTPException(409, "测试工单冲突")

    with monkeypatch.context() as patch:
        patch.setattr(tickets, "update_after_sale", unavailable)
        assert step(c, admin, path, case, "complete").status_code == 409
    assert [stock(c, p), stock(c, q)] == [v - 2 for v in before]
    with db.SessionLocal() as session:
        assert session.get(ShopOrder, oid).status == "shipped"
        assert session.get(ReturnCase, case["id"]).status == "returned"
        assert not session.scalar(select(RefundRecord))
        assert not session.scalar(select(StockMovement).filter_by(case_id=case["id"]))
    assert ok(step(c, admin, path, case, "complete"))["amount"] == quote["total"]
    assert [stock(c, p), stock(c, q)] == before
