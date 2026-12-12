"""Versioned additions to the public guide prompt. The safety policy stays in code."""

from fastapi import HTTPException
from sqlalchemy import select

from .eval_models import EvalSettings, PromptVersion


def iso(value):
    return value.isoformat() + "Z" if value else None


def prompt_view(row):
    if row is None:
        return {
            "id": "default",
            "version": 0,
            "body": "",
            "stable_prefix": True,
            "created_at": None,
        }
    return {
        "id": row.id,
        "version": row.version,
        "body": row.body,
        "stable_prefix": row.stable_prefix,
        "created_at": iso(row.created_at),
    }


def get_prompt(conn, shop_id, pid):
    if not pid or pid == "default":
        return prompt_view(None)
    p = conn.scalar(select(PromptVersion).filter_by(shop_id=shop_id, id=pid))
    if not p:
        raise HTTPException(404, "未找到本店提示词版本")
    return prompt_view(p)


def active_prompt(conn, shop_id):
    pid = conn.scalar(select(EvalSettings.active_id).where(EvalSettings.shop_id == shop_id))
    return get_prompt(conn, shop_id, pid)
