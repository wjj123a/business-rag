"""Versioned human approval, retrieval attribution and local issue grouping."""

import hashlib
import re
from collections import Counter, defaultdict
from datetime import timedelta

from fastapi import HTTPException
from sqlalchemy import func, select

from .models import (
    CandidateHit,
    CandidateReview,
    CustomerTurn,
    Feedback,
    Product,
    PublicExcerpt,
    Shop,
    Ticket,
    TicketMessage,
    User,
    utcnow,
)
from .models import KnowledgeCandidate as Candidate
from .shop_orders import lock_one
from .ticket_safety import normalized, public_copy, safe_note
from .tickets import iso, locked


def key(text):
    return hashlib.sha256(normalized(text).encode()).hexdigest()


def active_product(db, shop, pid):
    if pid is not None and not db.scalar(
        select(Product.id).filter_by(id=pid, shop_id=shop, active=True)
    ):
        raise HTTPException(422, "请选择本店在售商品，或移除商品关联。")


def audit(db, c, actor, action, note=""):
    db.add(CandidateReview(candidate_id=c.id, actor_id=actor, action=action, note=note))


def submit(db, shop, tid, actor, data):
    locked(db, shop, tid)
    public_copy(data.title, data.text)
    if len(normalized(data.title)) < 2:
        raise HTTPException(422, "请填写具体的公开问题")
    active_product(db, shop, data.product_id)
    last = db.scalar(
        select(Candidate).filter_by(ticket_id=tid).order_by(Candidate.version.desc()).limit(1)
    )
    if last and last.status == "pending":
        if (last.title, last.text, last.product_id) == (data.title, data.text, data.product_id):
            return last
        raise HTTPException(409, "已有待审核版本，请先审核或驳回。")
    c = Candidate(
        ticket_id=tid,
        shop_id=shop,
        author_id=actor,
        version=last.version + 1 if last else 1,
        title=data.title,
        text=data.text,
        product_id=data.product_id,
    )
    db.add(c)
    db.flush()
    audit(db, c, actor, "submit")
    return c


def retire(db, c, actor, action, note):
    e = lock_one(
        db, PublicExcerpt, PublicExcerpt.id == c.excerpt_id, PublicExcerpt.shop_id == c.shop_id
    )
    e.active = False
    c.status = "withdrawn"
    c.updated_at = utcnow()
    audit(db, c, actor, action, note)


def review(db, shop, cid, actor, data):
    # Serialize publication per shop so two tickets cannot race to own the same FAQ.
    lock_one(db, Shop, Shop.id == shop)
    tid = db.scalar(select(Candidate.ticket_id).filter_by(id=cid, shop_id=shop))
    if not tid:
        raise HTTPException(404, "候选不存在")
    locked(db, shop, tid)
    c = lock_one(db, Candidate, Candidate.id == cid, Candidate.shop_id == shop)
    safe_note(data.note)
    if data.action == "withdraw":
        if c.status != "published":
            raise HTTPException(409, "只能撤回当前发布的版本")
        retire(db, c, actor, "withdraw", data.note)
        c.note = data.note
        return c
    if c.status != "pending":
        raise HTTPException(409, "版本已处理，请刷新")
    if data.action == "publish":
        if not data.reviewed:
            raise HTTPException(422, "请先确认内容已核实、已去除私人信息且允许公开。")
        public_copy(c.title, c.text)
        active_product(db, shop, c.product_id)
        for old in db.scalars(select(Candidate).filter_by(shop_id=shop, status="published")):
            if old.ticket_id == tid:
                retire(db, old, actor, "supersede", f"已由第 {c.version} 版替换")
            elif old.product_id == c.product_id and normalized(old.title) == normalized(c.title):
                raise HTTPException(409, "同范围已有同名公开问答，请修订原工单的版本或先撤回。")
        e = PublicExcerpt(
            shop_id=shop,
            title=c.title,
            text=c.text,
            product_id=c.product_id,
            reviewer_id=actor,
            active=True,
        )
        db.add(e)
        db.flush()
        c.excerpt_id = e.id
        c.status = "published"
    else:
        c.status = "rejected"
    c.updated_at, c.reviewer_id, c.note = utcnow(), actor, data.note
    audit(db, c, actor, data.action, data.note)
    return c


def views(db, shop, cid=None):
    q = select(Candidate).where(Candidate.shop_id == shop)
    if cid:
        q = q.where(Candidate.id == cid)
    rows = db.scalars(q.order_by(Candidate.updated_at.desc())).all()
    ids = [c.id for c in rows]
    reviews = db.scalars(
        select(CandidateReview)
        .where(CandidateReview.candidate_id.in_(ids))
        .order_by(CandidateReview.created_at)
    ).all()
    users = dict(
        db.execute(
            select(User.id, User.username).where(User.id.in_({r.actor_id for r in reviews}))
        ).all()
    )
    history = defaultdict(list)
    for r in reviews:
        history[r.candidate_id].append(
            {
                "actor": users.get(r.actor_id, "原管理员"),
                "action": r.action,
                "note": r.note,
                "created_at": iso(r.created_at),
            }
        )
    hits = dict(
        db.execute(
            select(CandidateHit.candidate_id, func.count())
            .where(CandidateHit.candidate_id.in_(ids))
            .group_by(CandidateHit.candidate_id)
        ).all()
    )
    return [
        {
            "id": c.id,
            "ticket_id": c.ticket_id,
            "version": c.version,
            "title": c.title,
            "text": c.text,
            "product_id": c.product_id,
            "author": users.get(c.author_id, "原管理员"),
            "reviewer": users.get(c.reviewer_id),
            "status": c.status,
            "note": c.note,
            "created_at": iso(c.created_at),
            "updated_at": iso(c.updated_at),
            "hits": hits.get(c.id, 0),
            "reviews": history[c.id],
        }
        for c in rows
    ]


def grants(db, shop):
    # Private ticket text is never embedded or sent to the model. A digest permits
    # an exact repeat after the operator rewrites the approved public title.
    return {
        eid: (status, key(question))
        for eid, status, question in db.execute(
            select(Candidate.excerpt_id, Candidate.status, Ticket.question)
            .join(Ticket, Ticket.id == Candidate.ticket_id)
            .where(
                Candidate.shop_id == shop, Ticket.shop_id == shop, Candidate.excerpt_id.is_not(None)
            )
        )
    }


def exact(question, pool, current):
    from .guide_recall import PRIVATE

    if PRIVATE.search(question) or len(normalized(question)) < 3:
        return None
    digest = key(question)
    matches = []
    for eid, (status, alias) in pool.get("grants", {}).items():
        e = pool["excerpts"].get(eid)
        if not e or status != "published" or digest not in (key(e["title"]), alias):
            continue
        pid = e["product_id"]
        if pid and current and current != pid:
            continue
        if pid and not current:
            p = pool["products"][pid]
            if not any(
                normalized(s) in normalized(question) for s in [p["code"], p["name"], p["name"][:2]]
            ):
                continue
        matches.append(((pid is not None, digest == key(e["title"])), eid))
    if not matches:
        return None
    best = max(score for score, _ in matches)
    ids = [eid for score, eid in matches if score == best]
    return ids[0] if len(ids) == 1 else None


def record_hits(db, t, pool):
    if t.mode not in ("model", "fallback") or not t.evidence.get("excerpts"):
        return
    cited = {int(x) for x in re.findall(r"\[(\d{1,6})\]", t.answer)}
    # materialize() orders products first, then excerpts by (title, id).
    ids = sorted(t.evidence["excerpts"], key=lambda i: (pool["excerpts"][i]["title"], i))
    used = [eid for n, eid in enumerate(ids, 1 + len(t.evidence.get("products", []))) if n in cited]
    for cid in db.scalars(
        select(Candidate.id).where(
            Candidate.shop_id == t.shop_id,
            Candidate.status == "published",
            Candidate.excerpt_id.in_(used),
        )
    ):
        db.add(CandidateHit(candidate_id=cid, turn_id=t.id))


def clusters(rows):
    # Group similar wording without exporting a single service message.
    groups = []
    index = defaultdict(set)
    for t in rows:
        q = normalized(t.question)
        grams = {q[i : i + 2] for i in range(len(q) - 1)} or {q}
        candidates = set()
        for g in grams:
            candidates.update(index[g])
        best = None
        score = 0.62
        for i in sorted(candidates):
            other = groups[i][0]
            similarity = len(grams & other) / len(grams | other)
            if similarity >= score:
                best, score = i, similarity
        if best is None:
            best = len(groups)
            groups.append((grams, {"question": t.question, "ticket_ids": [], "count": 0}))
            for g in grams:
                index[g].add(best)
        entry = groups[best][1]
        entry["ticket_ids"].append(t.id)
        entry["count"] += 1
    return sorted((g for _, g in groups), key=lambda g: -g["count"])


def stats(db, shop, days):
    since = utcnow() - timedelta(days=days) if days else None
    tq = select(Ticket).where(Ticket.shop_id == shop)
    fq = select(Feedback.rating).join(CustomerTurn).where(CustomerTurn.shop_id == shop)
    hq = (
        select(func.count())
        .select_from(CandidateHit)
        .join(CustomerTurn)
        .where(CustomerTurn.shop_id == shop)
    )
    if since:
        tq = tq.where(Ticket.created_at >= since)
        fq = fq.where(Feedback.created_at >= since)
        hq = hq.where(CandidateHit.created_at >= since)
    rows = db.scalars(tq.order_by(Ticket.created_at.desc())).all()
    replies = Counter(
        db.scalars(
            select(TicketMessage.ticket_id).where(
                TicketMessage.ticket_id.in_([t.id for t in rows]), TicketMessage.role == "merchant"
            )
        )
    )
    ratings = Counter(db.scalars(fq))
    return {
        "total": len(rows),
        "resolved": sum(t.status == "resolved" for t in rows),
        "confirmed": sum(t.confirmed for t in rows),
        "positive": ratings["up"],
        "negative": ratings["down"],
        "handoffs": sum(bool(t.action_id) for t in rows),
        "first_contact_resolved": sum(
            t.confirmed and not t.reopened and replies[t.id] == 1 for t in rows
        ),
        "repeat_hits": db.scalar(hq),
        "by_reason": dict(Counter(t.kind for t in rows)),
        "clusters": clusters(rows),
    }


# Conservative topic checks supplement the general retrieval gate. They are independent
# of model self-confidence and use the same public evidence that the customer can inspect.
SPECIAL_TOPICS = (
    r"刻字|刺绣|印字|绣字|印标",
    r"礼盒|礼品包装|礼物包装|礼品袋",
    r"租赁|出租|租用",
    r"维修|修补|修理",
    r"保修|质保",
    r"团购|批量采购",
    r"自提|门店取",
    r"以旧换新|旧物回收",
    r"补寄|补发",
    r"试背|试穿",
    r"定制|定做",
    r"寄存|代存",
    r"清洗|水洗|机洗|干洗",
)


def missing_topic(question, view):
    evidence = " ".join(s["title"] + " " + s["text"] for s in view["sources"])
    return any(re.search(p, question) and not re.search(p, evidence) for p in SPECIAL_TOPICS)
