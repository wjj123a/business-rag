"""End-to-end requests, including replay under concurrent HTTP confirmation."""

from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import uuid4

from sqlalchemy import select
from test_store_guide import GUEST, ROOT, events

from app import agent_store, auth, db
from app.models import (
    ActionConfirmation,
    CartItem,
    CustomerMemory,
    Product,
    ProductVariant,
    User,
    utcnow,
)

pytest_plugins = ["test_store_guide"]
M = "/api/merchant/main/guide"


def login(c, name="buyer", code="main"):
    r = c.post(f"/api/store/{code}/register", json={"username": name, "password": "example-pass"})
    assert r.is_success, r.text
    return {"Authorization": "Bearer " + r.json()["token"]}


def merchant():
    with db.SessionLocal() as conn:
        return {
            "Authorization": "Bearer " + auth.session_response(conn.get(User, "admin"))["token"]
        }


def proposal(c, who, q="帮我把 B2001-02 加入购物车", **params):
    lines = events(c, q, who, **params)
    t = lines[-1]["turn"]
    assert t["mode"] == "agent" and t.get("action"), t
    return ROOT + "/actions/" + t["action"]["id"], lines[0]["session_id"]


def test_confirm_once_and_scope(site):
    c = site
    me = login(c)
    key = str(uuid4())
    url, sid = proposal(c, me, request_key=key)
    assert proposal(c, me, request_key=key) == (url, sid)
    with db.SessionLocal() as conn:
        assert not conn.scalar(select(CartItem))
    body = {"decision": "confirm"}
    assert c.post(url, headers=GUEST, json=body).status_code == 401
    assert c.post(url, headers=login(c, "other"), json=body).status_code == 404
    assert (
        c.post(
            url.replace("/main/", "/private/"), headers=login(c, code="private"), json=body
        ).status_code
        == 404
    )
    assert c.post(url, headers=me, json=dict(body, quantity=9)).status_code == 422

    def click(_):
        return c.post(url, headers=me, json=body).json()["status"]

    with ThreadPoolExecutor(3) as workers:
        assert list(workers.map(click, range(3))) == ["confirmed"] * 3
    with db.SessionLocal() as conn:
        assert conn.scalars(select(CartItem)).one().quantity == 1
    t = c.get(ROOT + "/sessions/" + sid, headers=me).json()[0]
    assert t["action"]["status"] == t["trace"]["status"] == "confirmed"
    assert sum(s["name"] == "顾客确认" for s in t["trace"]["steps"]) == 1


def test_fail_closed(site):
    c = site
    me = login(c)

    def post(url, d="confirm"):
        return c.post(url, headers=me, json={"decision": d}).json()["status"]

    url, _ = proposal(c, me)
    assert post(url, "dismiss") == post(url) == "dismissed"
    url, sid = proposal(c, me)
    with db.SessionLocal.begin() as conn:
        conn.get(ActionConfirmation, url.split("/")[-1]).expires_at = utcnow() - timedelta(
            seconds=1
        )
    assert c.get(ROOT + "/sessions/" + sid, headers=me).json()[0]["trace"]["status"] == "expired"
    assert post(url) == "expired"
    url, _ = proposal(c, me)
    with db.SessionLocal.begin() as conn:
        a = conn.get(ActionConfirmation, url.split("/")[-1])
        a.snapshot = dict(a.snapshot, quantity=5)
    assert post(url) == "stale"
    url, _ = proposal(c, me)
    with db.SessionLocal.begin() as conn:
        conn.scalar(
            select(ProductVariant)
            .join(Product)
            .where(Product.shop_id == "main", ProductVariant.sku == "B2001-02")
        ).price += 100
    assert post(url) == "stale"
    with db.SessionLocal() as conn:
        assert not conn.scalar(select(CartItem))


def test_handoff_is_explicit_and_private(site):
    c = site
    me = login(c)
    admin = merchant()
    q = "转人工，我想咨询团购样品"
    url, sid = proposal(c, me, q)
    assert c.get(M + "/handoffs", headers=admin).json() == []
    assert c.post(url, headers=me, json={"decision": "confirm"}).json()["status"] == "confirmed"
    (item,) = c.get(M + "/handoffs", headers=admin).json()
    assert item["question"] == q and item["status"] == "open"
    assert c.get(M + "/runs", headers=me).status_code in (401, 403)
    assert c.get(M.replace("main", "private") + "/runs", headers=admin).status_code == 403
    path = M + "/handoffs/" + item["id"]
    reply = "可以，请说明数量。"
    assert c.post(path, headers=admin, json={"reply": reply}).json()["status"] == "handled"
    assert c.post(path, headers=admin, json={"reply": "覆盖"}).status_code == 409
    assert reply in c.get(ROOT + "/sessions/" + sid, headers=me).json()[0]["action"]["result"]
    runs = c.get(M + "/runs", headers=admin).json()
    assert q not in str(runs) and reply not in str(runs) and runs[0]["steps"]


def test_preference_consent_expiry_and_product_followup(site):
    c = site
    me = login(c)
    url = ROOT + "/memory"
    pref = "500元以内防雨徒步背包"

    def put(value):
        return c.put(url, headers=me, json={"preference": value})

    assert put("13812345678").status_code == 422
    assert put(pref).json()["preference"] == pref
    assert c.get(url, headers=GUEST).status_code == 401
    assert c.get(url, headers=login(c, "other")).json()["preference"] == ""
    t = events(c, "按我的偏好推荐", me)[-1]["turn"]
    assert t["products"][0]["code"] == "B2001"
    assert put("").json()["expires_at"] is None
    put(pref)
    with db.SessionLocal.begin() as conn:
        conn.scalar(select(CustomerMemory)).expires_at = utcnow() - timedelta(seconds=1)
    assert c.get(url, headers=me).json()["preference"] == ""
    agent_store.expire_memories()
    with db.SessionLocal() as conn:
        assert not conn.scalar(select(CustomerMemory))
    lines = events(c, "比较 A1001 和 B2001，有视频吗", me)
    t = events(c, "第二款有库存吗", me, session_id=lines[0]["session_id"])[-1]["turn"]
    assert t["mode"] == "agent" and "B2001" in t["answer"], t


def test_cart_scope_after_exact_sku_and_media_revalidation(site):
    c = site
    me = login(c)
    lines = events(c, "B2001-02 有库存吗，有讲解视频吗", me)
    sid = lines[0]["session_id"]
    turn = lines[-1]["turn"]
    assert turn["mode"] == "agent" and turn["media"]
    assert [v["sku"] for v in turn["products"][0]["variants"]] == ["B2001-02"]
    t = events(c, "购物车一共多少钱，算上优惠", me, session_id=sid)[-1]["turn"]
    assert "空" in t["answer"] and "399" not in t["answer"]
    assert all(s["name"] != "单品估价" for s in t["trace"]["steps"])
    with db.SessionLocal.begin() as conn:
        conn.scalar(
            select(Product).where(Product.shop_id == "main", Product.code == "B2001")
        ).active = False
    old = c.get(ROOT + "/sessions/" + sid, headers=me).json()[0]
    assert old["mode"] == "withdrawn" and not old["media"] and not old["products"]
