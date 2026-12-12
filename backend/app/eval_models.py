"""Tenant-scoped evaluation snapshots. Real request spans stay on customer_turn.metrics."""

from sqlalchemy import (
    JSON,
    Boolean,
    Column,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)

from .db import Base
from .models import Record, utcnow


class PromptVersion(Record, Base):
    __tablename__ = "prompt_version"
    shop_id = Column(ForeignKey("shop.id"), nullable=False)
    version = Column(Integer, nullable=False)
    body = Column(Text, nullable=False)
    stable_prefix = Column(Boolean, nullable=False)
    actor_id = Column(String(64), nullable=False)
    __table_args__ = (UniqueConstraint("shop_id", "version"),)


class EvalSettings(Record, Base):
    __tablename__ = "eval_settings"
    shop_id = Column(ForeignKey("shop.id"), unique=True, nullable=False)
    active_id = Column(ForeignKey("prompt_version.id"))
    rates = Column(JSON, nullable=False, default=dict)


class PromptActivation(Record, Base):
    __tablename__ = "prompt_activation"
    shop_id = Column(ForeignKey("shop.id"), nullable=False, index=True)
    previous_id = Column(ForeignKey("prompt_version.id"))
    prompt_id = Column(ForeignKey("prompt_version.id"))
    actor_id = Column(String(64), nullable=False)


class EvalCase(Record, Base):
    __tablename__ = "eval_case"
    shop_id = Column(ForeignKey("shop.id"), nullable=False)
    builtin_key = Column(String(80))
    kind = Column(String(40), nullable=False)
    question = Column(Text, nullable=False)
    expected = Column(JSON, nullable=False)
    enabled = Column(Boolean, nullable=False, default=True)
    __table_args__ = (UniqueConstraint("shop_id", "builtin_key"),)


class EvalRun(Record, Base):
    __tablename__ = "eval_run"
    shop_id = Column(ForeignKey("shop.id"), nullable=False)
    actor_id = Column(String(64), nullable=False)
    name = Column(Text, nullable=False)
    status = Column(String(16), nullable=False, default="queued")
    config = Column(JSON, nullable=False)
    dataset_hash = Column(String(64), nullable=False)
    cases = Column(JSON, nullable=False)
    rates = Column(JSON, nullable=False)
    error = Column(Text, nullable=False, default="")
    updated_at = Column(DateTime, nullable=False, default=utcnow)
    finished_at = Column(DateTime)
    __table_args__ = (
        Index("ix_eval_shop_time", "shop_id", "created_at"),
        Index("ix_eval_queue", "status", "created_at"),
    )


class EvalResult(Record, Base):
    __tablename__ = "eval_result"
    run_id = Column(ForeignKey("eval_run.id"), nullable=False)
    ordinal = Column(Integer, nullable=False)
    output = Column(JSON, nullable=False)
    review = Column(String(8))
    note = Column(Text, nullable=False, default="")
    reviewer_id = Column(String(64))
    reviewed_at = Column(DateTime)
    __table_args__ = (UniqueConstraint("run_id", "ordinal"),)
