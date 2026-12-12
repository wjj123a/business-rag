"""Exercise the service-to-knowledge boundary through the same HTTP endpoints as both UIs."""

from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

from sqlalchemy import select
from test_agent_integration import M, login, merchant
from test_store_guide import GUEST, ROOT, events

from app import db, guide_model, rag_stream, tickets
from app.models import KnowledgeCandidate, Product, PublicExcerpt, Ticket

pytest_plugins = ["test_store_guide"]
Q = "可以提供礼盒包装吗？"
A = "可以在下单前咨询商家选择牛皮纸礼盒包装。"


def post(c, path, h, **body):
    r = c.post(path, headers=h, json=body)
    assert r.is_success, (path, r.status_code, r.text)
    return r.json()


def update(c, p, h, action, text="", key=None):
    return post(c, p, h, action=action, text=text, request_key=key or str(uuid4()))


def ask(c, q=Q, who=GUEST, **kw):
    return events(c, q, who, **kw)[-1]["turn"]


def test_publish_recall_revise_withdraw_and_no_unreviewed_cloud(site, monkeypatch):
    c = site
    h = merchant()
    guest = {"X-Guest-ID": str(uuid4())}
    key = str(uuid4())
    first = ask(c, request_key=key)
    assert first["mode"] == "unknown"
    t = first["ticket"]
    assert t["kind"] == "unknown" and ask(c, request_key=key)["ticket"]["id"] == t["id"]
    path = M + "/tickets/" + t["id"]
    mine = ROOT + "/tickets/" + t["id"]
    assert update(c, path, h, "claim")["assignee"] == "admin"
    update(c, path, h, "message", "私人答复勿公开")
    assert "私人答复勿公开" in str(c.get(mine, headers=GUEST).json())
    assert update(c, mine, GUEST, "resolve")["confirmed"]
    assert (
        c.post(
            path,
            headers=h,
            json={"action": "resolve", "text": "旧页面回复", "request_key": str(uuid4())},
        ).status_code
        == 409
    )
    draft = post(c, path + "/candidates", h, title="礼盒包装服务", text=A)
    cid = M + "/candidates/" + draft["id"]
    assert draft["status"] == "pending" and draft["version"] == 1
    assert c.post(cid, headers=h, json={"action": "publish"}).status_code == 422
    sent = []

    async def stream(body, usage):
        sent.append(str(body))
        yield "无法确认。"

    monkeypatch.setattr(guide_model.settings, "api_key", "test")
    monkeypatch.setattr(rag_stream, "stream_payload", stream)
    before = ask(c, who=guest)
    assert A not in str(before) and not sent
    post(c, cid, h, action="publish", reviewed=True)
    lines = events(c, Q, guest)
    reply = lines[-1]["turn"]
    assert A in reply["answer"] and "[1]" in reply["answer"] and not sent
    assert "私人答复" not in str(reply) and reply["ticket"] is None
    assert c.get(M + "/candidates", headers=h).json()[0]["hits"] == 1
    stats = c.get(M + "/ticket-stats?days=7", headers=h).json()
    assert stats["repeat_hits"] == stats["first_contact_resolved"] == 1
    assert stats["clusters"][0]["count"] == 2
    other = c.post(
        ROOT.replace("/main/", "/private/") + "/ask",
        headers=guest,
        json={"question": Q, "request_key": str(uuid4())},
    )
    assert other.is_success and A not in other.text
    with db.SessionLocal() as conn:
        eid = conn.get(KnowledgeCandidate, draft["id"]).excerpt_id
    assert c.patch(M + "/excerpts/" + eid, headers=h, json={"active": False}).status_code == 409
    newer = post(c, path + "/candidates", h, title=Q, text="礼盒包装可选蓝色。")
    assert newer["version"] == 2
    assert A in ask(c, who=guest)["answer"]
    link = M + "/candidates/" + newer["id"]
    post(c, link, h, action="publish", reviewed=True)
    assert "蓝色" in ask(c, who=guest)["answer"]
    history = c.get(ROOT + "/sessions/" + lines[0]["session_id"], headers=guest).json()
    assert history[0]["mode"] == "withdrawn" and A not in str(history)
    post(c, link, h, action="withdraw", note="服务暂停")
    assert ask(c, who=guest)["mode"] == "unknown"
    versions = c.get(M + "/candidates", headers=h).json()
    assert all(x["status"] == "withdrawn" for x in versions)
    assert {r["action"] for v in versions for r in v["reviews"]} == {
        "submit",
        "publish",
        "withdraw",
        "supersede",
    }


def test_feedback_privacy_ownership_replay_and_reopen(site):
    c = site
    h = merchant()
    me = login(c)
    other = login(c, "other")
    turn = ask(c, "A1001 的容量是多少", me)
    assert turn["ticket"] is None
    p = ROOT + "/turns/" + turn["id"] + "/feedback"
    payload = {"rating": "down", "reason": "没有提到隔层"}
    assert c.put(p, headers=other, json=payload).status_code == 404
    assert c.put(p, headers=me, json=dict(payload, reason="电话 138 1234 5678")).status_code == 422

    def vote(_):
        return c.put(p, headers=me, json=payload).json()["ticket"]["id"]

    with ThreadPoolExecutor(2) as pool:
        a, b = pool.map(vote, range(2))
    assert a == b
    mine = ROOT + "/tickets/" + a
    staff = M + "/tickets/" + a
    assert c.get(mine, headers=other).status_code == 404
    assert c.get(staff, headers=me).status_code in (401, 403)
    assert c.get(staff.replace("main", "private"), headers=h).status_code == 403
    assert c.get(mine, headers=GUEST).status_code == 404
    key = str(uuid4())
    for _ in range(2):
        update(c, staff, h, "message", "已补充说明", key)
    assert (
        c.post(
            staff, headers=h, json={"action": "message", "text": "篡改", "request_key": key}
        ).status_code
        == 409
    )
    assert (
        len([x for x in c.get(mine, headers=me).json()["messages"] if x["role"] == "merchant"]) == 1
    )
    assert update(c, mine, me, "resolve")["confirmed"]
    assert not update(c, mine, me, "message", "还有疑问")["confirmed"]
    stats = c.get(M + "/ticket-stats", headers=h).json()
    assert stats["negative"] == 1 and stats["resolved"] == 0
    for text in [
        "联系我 １３８１２３４５６７８",
        "邮箱 abc@example.com",
        "收货地址：春华路1号",
        "内部成本不可透露",
        "订单号 1234abcd",
        "我的订单abcd1234可以退款吗",
        "尾号为ABCDEF12的订单",
    ]:
        assert (
            c.post(
                staff + "/candidates", headers=h, json={"title": "隔层", "text": text}
            ).status_code
            == 422
        )
    rejected = post(c, staff + "/candidates", h, title="隔层问题", text="待核实的描述")
    assert (
        post(c, M + "/candidates/" + rejected["id"], h, action="reject", note="未核实")["status"]
        == "rejected"
    )
    assert (
        c.post(
            M + "/candidates/" + rejected["id"],
            headers=h,
            json={"action": "publish", "reviewed": True},
        ).status_code
        == 409
    )


def test_handoff_requires_confirmation_and_legacy_sync(site):
    c = site
    h = merchant()
    me = login(c)
    t = ask(c, "转人工，我想咨询团购", me)
    assert t["ticket"] is None
    p = ROOT + "/turns/" + t["id"] + "/feedback"
    assert c.put(p, headers=me, json={"rating": "down"}).status_code == 409
    post(c, ROOT + "/actions/" + t["action"]["id"], me, decision="confirm")
    (item,) = c.get(M + "/handoffs", headers=h).json()
    update(c, M + "/tickets/" + item["ticket_id"], h, "message", "请告诉我预计件数")
    assert c.get(M + "/handoffs", headers=h).json()[0]["status"] == "handled"
    with db.SessionLocal.begin() as conn:
        assert tickets.backfill(conn) == 0
        assert conn.scalars(select(Ticket)).one().kind == "handoff"


def test_product_scope_and_disabled_seed(site):
    from app.guide_seed import OLD, seed_guide
    from app.models import Shop

    c = site
    h = merchant()
    with db.SessionLocal.begin() as conn:

        def pid(code):
            return conn.scalar(select(Product.id).filter_by(shop_id="main", code=code))

        a, b, foreign = (
            pid("A1001"),
            pid("B2001"),
            conn.scalar(select(Product.id).filter_by(shop_id="private")),
        )
        e = conn.scalar(select(PublicExcerpt).filter_by(shop_id="main", seed_key="returns"))
        e.active = False
        e.text = OLD["returns"]
        seed_guide(conn, conn.get(Shop, "main"))
        assert not e.active and "订单详情" in e.text
    q = "这款支持刺绣吗"
    t = ask(c, q, product_id=a)
    path = M + "/tickets/" + t["ticket"]["id"] + "/candidates"
    assert (
        c.post(
            path, headers=h, json={"title": q, "text": "提供刺绣", "product_id": foreign}
        ).status_code
        == 422
    )
    draft = post(c, path, h, title=q, text="提供刺绣", product_id=a)
    post(c, M + "/candidates/" + draft["id"], h, action="publish", reviewed=True)
    assert "提供刺绣" in ask(c, q, product_id=a)["answer"]
    assert "提供刺绣" not in str(ask(c, q, product_id=b))


def test_order_privacy_and_no_hidden_characters(site):
    from app.ticket_safety import redact, safe_query

    assert safe_query("查询订单号 abcd1234 的物流")
    assert not safe_query("查询订单号 abcd\u200b1234 的物流")
    assert "abcd1234" not in redact("我的订单abcd1234可以退款吗")
    assert "ABCDEF12" not in redact("尾号为ABCDEF12的订单")
    assert (
        site.post(
            ROOT + "/ask",
            headers=GUEST,
            json={"question": "查询订单号 abcd\u200b1234 的物流", "request_key": str(uuid4())},
        ).status_code
        == 422
    )


def test_legacy_import_preserves_dates_and_does_not_inflate_week(site):
    from datetime import timedelta

    from sqlalchemy import delete

    from app.models import ActionConfirmation, TicketMessage, utcnow

    me = login(site)
    a = ask(site, "转人工，我想咨询团购", me)["action"]
    post(site, ROOT + "/actions/" + a["id"], me, decision="confirm")
    with db.SessionLocal.begin() as conn:
        # Simulate a 0006 installation containing an old confirmed and answered request.
        conn.execute(delete(TicketMessage))
        conn.execute(delete(Ticket))
        prior = conn.get(ActionConfirmation, a["id"])
        prior.used_at = utcnow() - timedelta(days=40)
        prior.replied_at = prior.used_at + timedelta(hours=2)
        prior.reply = "历史回复"
        assert tickets.backfill(conn) == 1
        assert tickets.backfill(conn) == 0
        t = conn.scalars(select(Ticket)).one()
        assert (t.created_at, t.updated_at) == (prior.used_at, prior.replied_at)
    assert site.get(M + "/ticket-stats", headers=merchant()).json()["total"] == 0
