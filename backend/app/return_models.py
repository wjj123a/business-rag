"""Whole-order service cases and immutable accounting entries for simulated transactions."""

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Column,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    text,
)

from .db import Base
from .models import Record

ACTIVE = ("requested", "approved", "returned")
_OPEN = text("status IN ('requested','approved','returned')")


class ReturnCase(Record, Base):
    __tablename__ = "return_case"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    customer_id = Column(String(64), ForeignKey("customer.id"), nullable=False)
    order_id = Column(String(64), ForeignKey("shop_order.id"), nullable=False)
    ticket_id = Column(String(64), ForeignKey("ticket.id"), nullable=False, unique=True)
    request_key = Column(String(64), nullable=False)
    kind = Column(String(12), nullable=False)
    status = Column(String(16), nullable=False)
    reason = Column(Text, nullable=False)
    amount = Column(BigInteger, nullable=False)
    note = Column(Text, nullable=False, default="")
    __table_args__ = (
        UniqueConstraint("customer_id", "request_key"),
        Index("ix_return_case_order", "order_id", "created_at"),
        Index(
            "uq_active_return", "order_id", unique=True, sqlite_where=_OPEN, postgresql_where=_OPEN
        ),
        CheckConstraint("(kind='exchange' AND amount=0) OR (kind='return' AND amount>0)"),
        CheckConstraint(
            "status IN ('requested','approved','returned','completed','rejected','cancelled')"
        ),
    )


class RefundRecord(Record, Base):
    __tablename__ = "refund_record"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    order_id = Column(String(64), ForeignKey("shop_order.id"), nullable=False, unique=True)
    case_id = Column(String(64), ForeignKey("return_case.id"), unique=True)
    amount = Column(BigInteger, nullable=False)
    __table_args__ = (CheckConstraint("amount > 0"),)


class StockMovement(Record, Base):
    __tablename__ = "stock_movement"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    variant_id = Column(String(64), ForeignKey("product_variant.id"), nullable=False)
    order_id = Column(String(64), ForeignKey("shop_order.id"), index=True)
    case_id = Column(String(64), ForeignKey("return_case.id"))
    reason = Column(String(24), nullable=False)
    delta = Column(BigInteger, nullable=False)
    balance = Column(BigInteger, nullable=False)
    __table_args__ = (
        Index("ix_stock_variant_created", "variant_id", "created_at"),
        CheckConstraint("delta <> 0 AND balance >= 0"),
    )
