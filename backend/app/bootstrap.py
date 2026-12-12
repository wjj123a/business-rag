"""Initialize a fresh installation. Demo files follow the public ingestion path."""

import argparse
import getpass
import hashlib
import os
import time
from io import BytesIO

from openpyxl import Workbook
from sqlalchemy import select

from .auth import hasher
from .commerce import seed_catalog
from .config import settings
from .db import SessionLocal
from .models import Document, DocumentVersion, KnowledgeBase, Shop, User


def samples():
    yield (
        "电子发票申请指南.md",
        """# 星禾生活电子发票（虚构示例）
## 如何申请电子发票
订单确认收货后，进入「我的订单」，在订单详情选择「申请发票」。个人抬头填写姓名，企业抬头填写企业全称和纳税人识别号。提交后正常在 2 个工作日内开具，可在「发票中心」下载。
## 抬头填错怎么办
在「发票中心」选择原发票，点击「申请换开」并填写正确抬头。请勿在知识库问答中提交真实税号、订单号或个人信息。
""".encode(),
    )
    yield (
        "星禾生活售后手册.md",
        """# 星禾生活售后手册（虚构示例）
## 七天无理由退货
普通商品自签收次日起七天内可申请无理由退货。商品须保持完好，配件、吊牌和赠品应齐全。定制商品和已拆封的贴身用品不适用本店示例规则。
无理由退货的寄回运费由买家承担。质量问题经核实后由店铺承担合理运费。
## 换货流程
在订单售后页选择换货，填写需要的尺码并上传商品照片。客服确认库存后发送退回地址。缺货时先联系顾客确认退款或等待补货。
""".encode(),
    )
    yield (
        "会员活动说明.md",
        """# 星禾生活会员活动（虚构示例）
会员日每月 8 日举行。单笔商品实付满 299 元可减 30 元，不与新人券叠加。运费不计入门槛。退款后如剩余金额不足门槛，按活动分摊金额重新计算退款。
""".encode(),
    )
    yield (
        "商品与配送指南.md",
        """# 星禾生活商品与配送（虚构示例）
## 轻行双肩包 A1001
容量 18 升，净重 460 克，适合通勤。面料可防轻微泼溅，不适合长时间淋雨。
## 远途双肩包 B2001
容量 28 升，净重 780 克，附独立防雨罩。
## 发货
现货付款后 48 小时内发出。预售商品以商品页标注的发货日期为准。
""".encode(),
    )
    w = Workbook()
    s = w.active
    s.title = "区域月报"
    s.append(["地区", "SKU", "月份", "销售额(元)"])
    for region, sku, values in [
        ("华东", "A1001", [60000, 70000, 50000]),
        ("华东", "B2001", [40000, 50000, 30000]),
        ("华南", "A1001", [11000, 12000, 13000]),
    ]:
        for m, v in enumerate(values, 1):
            s.append([region, sku, f"2026-0{m}", v])
    b = BytesIO()
    w.save(b)
    yield "2026年一季度销售示例.xlsx", b.getvalue()


def bootstrap(demo=False):
    if len(settings.jwt_secret) < 32:
        raise RuntimeError("请先设置 JWT_SECRET")
    with SessionLocal.begin() as db:
        user = db.scalar(select(User).where(User.username == "admin"))
        password = os.getenv("INITIAL_ADMIN_PASSWORD")
        if not user:
            password = password or getpass.getpass("设置管理员密码（至少 12 位）: ")
            if len(password) < 12:
                raise ValueError("密码过短")
            user = User(username="admin", password_hash=hasher.hash(password), is_admin=True)
            db.add(user)
        shop = db.scalar(select(Shop).filter_by(code="main"))
        if not shop:
            shop = Shop(name="星禾生活旗舰店", code="main")
            db.add(shop)
            db.flush()
        seed_catalog(db, shop)
        if demo:
            kb = db.scalar(select(KnowledgeBase).filter_by(shop_id=shop.id, name="电商示例库"))
            if not kb:
                kb = KnowledgeBase(shop_id=shop.id, name="电商示例库", kind="general")
                db.add(kb)
                db.flush()
    if not demo:
        return
    from fastapi.testclient import TestClient

    from .ingest import worker_once
    from .main import app

    with TestClient(app) as c:
        password = password or getpass.getpass("管理员密码: ")

        def req(method, path, **kw):
            r = c.request(method, "/api" + path, **kw)
            if r.is_error:
                raise RuntimeError(f"{path} {r.status_code} {r.text[:300]}")
            return r.json()

        token = req("POST", "/login", json={"username": "admin", "password": password})["token"]
        c.headers["Authorization"] = "Bearer " + token
        for name, raw in samples():
            with SessionLocal() as db:
                if db.scalar(
                    select(Document.id).where(Document.kb_id == kb.id, Document.title == name)
                ):
                    continue
            task = req(
                "POST",
                "/uploads",
                json={
                    "kb_id": kb.id,
                    "filename": name,
                    "size": len(raw),
                    "sha256": hashlib.sha256(raw).hexdigest(),
                },
            )
            path = "/uploads/" + task["id"]
            if not task.get("version_id"):
                for i, start in enumerate(range(0, len(raw), task["part_size"]), 1):
                    req(
                        "PUT",
                        path + f"/parts/{i}",
                        content=raw[start : start + task["part_size"]],
                    )
            vid = task.get("version_id") or req("POST", path + "/complete")["version_id"]
            for _ in range(180):
                with SessionLocal() as db:
                    ver = db.get(DocumentVersion, vid)
                    if ver.status in ("ready", "published", "review", "failed"):
                        break
                if not worker_once():
                    time.sleep(0.5)
            if ver.status == "ready":
                req("POST", f"/versions/{vid}/publish", json={})
            elif ver.status != "published":
                raise RuntimeError(f"{name} {ver.status} {ver.error}")
            print("已发布", name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--demo", action="store_true")
    bootstrap(parser.parse_args().demo)
