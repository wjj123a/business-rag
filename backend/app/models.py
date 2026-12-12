from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    false,
)

from .db import Base


def utcnow():
    return datetime.now(UTC).replace(tzinfo=None)


class Record:
    id = Column(String(64), primary_key=True, default=lambda: uuid4().hex)
    created_at = Column(DateTime, nullable=False, default=utcnow)


class User(Record, Base):
    __tablename__ = "app_user"
    # NULL identifies the original installation, never a wildcard.
    workspace_id = Column(String(64), nullable=True, index=True)
    username = Column(Text, nullable=False, default="")
    password_hash = Column(Text, nullable=False, default="")
    is_admin = Column(Boolean, nullable=False, default=False)
    active = Column(Boolean, nullable=False, default=True)
    __table_args__ = (UniqueConstraint("username"),)


class DeviceGrant(Record, Base):
    """Legacy schema from migration 0002. Account login no longer uses these rows."""

    __tablename__ = "device_grant"
    issuer_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    digest = Column(String(64), nullable=False, unique=True)
    activated_at = Column(DateTime, nullable=True)
    expires_at = Column(DateTime, nullable=False, index=True)


class Shop(Record, Base):
    __tablename__ = "shop"
    workspace_id = Column(String(64), nullable=True, index=True)
    name = Column(Text, nullable=False, default="")
    code = Column(Text, nullable=False, default="")
    __table_args__ = (UniqueConstraint("code"),)


class KnowledgeBase(Record, Base):
    __tablename__ = "knowledge_base"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    name = Column(Text, nullable=False, default="")
    kind = Column(Text, nullable=False, default="")
    __table_args__ = (UniqueConstraint("shop_id", "name"),)


class Member(Record, Base):
    __tablename__ = "kb_member"
    kb_id = Column(String(64), ForeignKey("knowledge_base.id"), nullable=False)
    user_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    role = Column(Text, nullable=False, default="")
    __table_args__ = (
        UniqueConstraint("kb_id", "user_id"),
        Index("ix_kb_member_user_id", "user_id"),
    )


class StoredFile(Record, Base):
    __tablename__ = "stored_file"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    sha256 = Column(Text, nullable=False, default="")
    size = Column(Integer, nullable=False, default=0)
    object_key = Column(Text, nullable=False, default="")
    mime = Column(Text, nullable=False, default="")
    __table_args__ = (UniqueConstraint("shop_id", "sha256", "size"),)


class Document(Record, Base):
    __tablename__ = "document"
    kb_id = Column(String(64), ForeignKey("knowledge_base.id"), nullable=False)
    title = Column(Text, nullable=False, default="")
    __table_args__ = (Index("ix_document_kb_id", "kb_id"),)


class UploadTask(Record, Base):
    __tablename__ = "upload_task"
    kb_id = Column(String(64), ForeignKey("knowledge_base.id"), nullable=False)
    user_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    document_id = Column(String(64), ForeignKey("document.id"), nullable=True)
    filename = Column(Text, nullable=False, default="")
    size = Column(Integer, nullable=False, default=0)
    sha256 = Column(Text, nullable=False, default="")
    part_size = Column(Integer, nullable=False, default=0)
    status = Column(Text, nullable=False, default="")
    storage_id = Column(Text, nullable=True)
    object_key = Column(Text, nullable=False, default="")
    version_id = Column(Text, nullable=True)
    error = Column(Text, nullable=True)
    __table_args__ = (Index("ix_upload_task_kb_id", "kb_id", "user_id", "sha256", "status"),)


class UploadPart(Record, Base):
    __tablename__ = "upload_part"
    upload_id = Column(String(64), ForeignKey("upload_task.id"), nullable=False)
    part_no = Column(Integer, nullable=False, default=0)
    size = Column(Integer, nullable=False, default=0)
    checksum = Column(Text, nullable=False, default="")
    etag = Column(Text, nullable=False, default="")
    __table_args__ = (UniqueConstraint("upload_id", "part_no"),)


class DocumentVersion(Record, Base):
    __tablename__ = "document_version"
    document_id = Column(String(64), ForeignKey("document.id"), nullable=False)
    file_id = Column(String(64), ForeignKey("stored_file.id"), nullable=False)
    version_no = Column(Integer, nullable=False, default=0)
    status = Column(Text, nullable=False, default="")
    error = Column(Text, nullable=True)
    valid_from = Column(DateTime, nullable=True)
    valid_to = Column(DateTime, nullable=True)
    published_at = Column(DateTime, nullable=True)
    __table_args__ = (
        UniqueConstraint("document_id", "version_no"),
        Index("ix_document_version_document_id", "document_id", "status", "valid_from"),
    )


class IngestJob(Record, Base):
    __tablename__ = "ingest_job"
    auto_publish = Column(Boolean, nullable=False, default=False, server_default=false())
    version_id = Column(String(64), ForeignKey("document_version.id"), nullable=False)
    stage = Column(Text, nullable=False, default="")
    status = Column(Text, nullable=False, default="")
    attempt = Column(Integer, nullable=False, default=0)
    next_run_at = Column(DateTime, nullable=True)
    lease_until = Column(DateTime, nullable=True)
    claim_token = Column(Text, nullable=True)
    error = Column(Text, nullable=True)
    __table_args__ = (
        UniqueConstraint("version_id"),
        Index("ix_ingest_job_status", "status", "next_run_at"),
    )


class OutboxEvent(Record, Base):
    __tablename__ = "outbox_event"
    job_id = Column(String(64), ForeignKey("ingest_job.id"), nullable=False)
    status = Column(Text, nullable=False, default="")
    payload = Column(JSON, nullable=False, default=dict)
    attempt = Column(Integer, nullable=False, default=0)
    available_at = Column(DateTime, nullable=True)
    sent_at = Column(DateTime, nullable=True)
    error = Column(Text, nullable=True)
    __table_args__ = (Index("ix_outbox_event_status", "status", "available_at"),)


class SheetTable(Record, Base):
    __tablename__ = "sheet_table"
    version_id = Column(String(64), ForeignKey("document_version.id"), nullable=False)
    sheet_name = Column(Text, nullable=False, default="")
    range_addr = Column(Text, nullable=False, default="")
    headers = Column(JSON, nullable=False, default=dict)
    issue = Column(Text, nullable=True)
    approved = Column(Boolean, nullable=False, default=False)
    __table_args__ = (UniqueConstraint("version_id", "sheet_name", "range_addr"),)


class SheetFact(Record, Base):
    __tablename__ = "sheet_fact"
    table_id = Column(String(64), ForeignKey("sheet_table.id"), nullable=False)
    cell_addr = Column(Text, nullable=False, default="")
    metric = Column(Text, nullable=False, default="")
    region = Column(Text, nullable=False, default="")
    sku = Column(Text, nullable=False, default="")
    period = Column(Text, nullable=False, default="")
    value = Column(Numeric(30, 8), nullable=True)
    unit = Column(Text, nullable=False, default="")
    role = Column(Text, nullable=False, default="")
    raw_value = Column(Text, nullable=True)
    formula = Column(Text, nullable=True)
    dimensions = Column(JSON, nullable=False, default=dict)
    __table_args__ = (
        UniqueConstraint("table_id", "cell_addr"),
        Index("ix_sheet_fact_table_id", "table_id", "metric", "period"),
    )


class DocumentChunk(Record, Base):
    __tablename__ = "document_chunk"
    version_id = Column(String(64), ForeignKey("document_version.id"), nullable=False)
    chunk_no = Column(Integer, nullable=False, default=0)
    content = Column(Text, nullable=False, default="")
    locator = Column(Text, nullable=False, default="")
    kind = Column(Text, nullable=False, default="")
    table_id = Column(String(64), ForeignKey("sheet_table.id"), nullable=True)
    __table_args__ = (UniqueConstraint("version_id", "chunk_no"),)


class ChatSession(Record, Base):
    __tablename__ = "chat_session"
    user_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    kb_id = Column(String(64), ForeignKey("knowledge_base.id"), nullable=False)
    title = Column(Text, nullable=False, default="")
    __table_args__ = (Index("ix_chat_session_user_id", "user_id", "created_at"),)


class ChatMessage(Record, Base):
    __tablename__ = "chat_message"
    session_id = Column(String(64), ForeignKey("chat_session.id"), nullable=False)
    role = Column(Text, nullable=False, default="")
    content = Column(Text, nullable=False, default="")
    status = Column(Text, nullable=False, default="")
    __table_args__ = (Index("ix_chat_message_session_id", "session_id", "created_at"),)


class QaRun(Record, Base):
    __tablename__ = "qa_run"
    user_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    question_id = Column(String(64), ForeignKey("chat_message.id"), nullable=False)
    answer_id = Column(String(64), ForeignKey("chat_message.id"), nullable=False)
    request_key = Column(Text, nullable=False, default="")
    route = Column(Text, nullable=False, default="")
    status = Column(Text, nullable=False, default="")
    detail = Column(JSON, nullable=False, default=dict)
    __table_args__ = (
        UniqueConstraint("user_id", "request_key"),
        UniqueConstraint("answer_id"),
    )


class RetrievalHit(Record, Base):
    __tablename__ = "retrieval_hit"
    run_id = Column(String(64), ForeignKey("qa_run.id"), nullable=False)
    chunk_id = Column(String(64), ForeignKey("document_chunk.id"), nullable=False)
    bm25_rank = Column(Integer, nullable=True)
    vector_rank = Column(Integer, nullable=True)
    rrf_score = Column(Float, nullable=True)
    rerank_score = Column(Float, nullable=True)
    in_context = Column(Boolean, nullable=False, default=False)
    __table_args__ = (UniqueConstraint("run_id", "chunk_id"),)


class AnswerCitation(Record, Base):
    __tablename__ = "answer_citation"
    message_id = Column(String(64), ForeignKey("chat_message.id"), nullable=False)
    ordinal = Column(Integer, nullable=False, default=0)
    version_id = Column(String(64), ForeignKey("document_version.id"), nullable=False)
    chunk_id = Column(String(64), ForeignKey("document_chunk.id"), nullable=True)
    table_id = Column(String(64), ForeignKey("sheet_table.id"), nullable=True)
    locator = Column(Text, nullable=False, default="")
    excerpt = Column(Text, nullable=False, default="")
    __table_args__ = (UniqueConstraint("message_id", "ordinal"),)


class CitationFact(Record, Base):
    __tablename__ = "citation_fact"
    citation_id = Column(String(64), ForeignKey("answer_citation.id"), nullable=False)
    fact_id = Column(String(64), ForeignKey("sheet_fact.id"), nullable=False)
    __table_args__ = (UniqueConstraint("citation_id", "fact_id"),)


class Customer(Record, Base):
    __tablename__ = "customer"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    username = Column(Text, nullable=False)
    password_hash = Column(Text, nullable=False)
    __table_args__ = (UniqueConstraint("shop_id", "username"),)


class Product(Record, Base):
    __tablename__ = "product"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    code = Column(Text, nullable=False)
    name = Column(Text, nullable=False)
    category = Column(Text, nullable=False)
    description = Column(Text, nullable=False)
    image = Column(Text, nullable=False)
    active = Column(Boolean, nullable=False, default=True)
    __table_args__ = (UniqueConstraint("shop_id", "code"),)


class ProductVariant(Record, Base):
    __tablename__ = "product_variant"
    product_id = Column(String(64), ForeignKey("product.id"), nullable=False)
    sku = Column(Text, nullable=False)
    label = Column(Text, nullable=False)
    price = Column(Integer, nullable=False)
    stock = Column(BigInteger, nullable=False)
    __table_args__ = (
        UniqueConstraint("product_id", "sku"),
        CheckConstraint("price > 0"),
        CheckConstraint("stock >= 0"),
    )


class CartItem(Record, Base):
    __tablename__ = "cart_item"
    customer_id = Column(String(64), ForeignKey("customer.id"), nullable=False)
    variant_id = Column(String(64), ForeignKey("product_variant.id"), nullable=False)
    quantity = Column(Integer, nullable=False)
    __table_args__ = (
        UniqueConstraint("customer_id", "variant_id"),
        CheckConstraint("quantity BETWEEN 1 AND 20"),
    )


class ShopOrder(Record, Base):
    __tablename__ = "shop_order"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    customer_id = Column(String(64), ForeignKey("customer.id"), nullable=False)
    request_key = Column(String(64), nullable=False)
    request_hash = Column(String(64), nullable=False)
    status = Column(String(24), nullable=False)
    subtotal = Column(BigInteger, nullable=False)
    discount = Column(BigInteger, nullable=False)
    total = Column(BigInteger, nullable=False)
    recipient = Column(Text, nullable=False)
    address = Column(Text, nullable=False)
    __table_args__ = (
        UniqueConstraint("customer_id", "request_key"),
        Index("ix_shop_order_shop_created", "shop_id", "created_at"),
        Index("ix_shop_order_customer_created", "customer_id", "created_at"),
        Index("ix_shop_order_status_created", "status", "created_at"),
        CheckConstraint("discount >= 0 AND total = subtotal - discount AND total > 0"),
        CheckConstraint(
            "status IN ('pending','paid','shipped','completed','cancelled','refunded')"
        ),
    )


class OrderItem(Record, Base):
    __tablename__ = "order_item"
    order_id = Column(String(64), ForeignKey("shop_order.id"), nullable=False)
    variant_id = Column(String(64), ForeignKey("product_variant.id"), nullable=False)
    name = Column(Text, nullable=False)
    sku = Column(Text, nullable=False)
    label = Column(Text, nullable=False)
    image = Column(Text, nullable=False)
    price = Column(Integer, nullable=False)
    quantity = Column(Integer, nullable=False)
    __table_args__ = (
        UniqueConstraint("order_id", "variant_id"),
        CheckConstraint("price > 0 AND quantity > 0"),
    )


class OrderEvent(Record, Base):
    __tablename__ = "order_event"
    order_id = Column(String(64), ForeignKey("shop_order.id"), nullable=False)
    status = Column(String(24), nullable=False)
    note = Column(Text, nullable=False)
    __table_args__ = (Index("ix_order_event_order_created", "order_id", "created_at"),)


class PublicExcerpt(Record, Base):
    __tablename__ = "public_excerpt"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False, index=True)
    version_id = Column(String(64), ForeignKey("document_version.id"), index=True)
    # A reparse can replace chunk rows. A missing original invalidates the grant.
    chunk_id = Column(String(64))
    product_id = Column(String(64), ForeignKey("product.id"))
    title = Column(Text, nullable=False)
    text = Column(Text, nullable=False)
    active = Column(Boolean, nullable=False, default=False)
    reviewer_id = Column(String(64), ForeignKey("app_user.id"))
    seed_key = Column(String(64))
    __table_args__ = (UniqueConstraint("shop_id", "seed_key"),)


class ProductMedia(Record, Base):
    __tablename__ = "product_media"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False, index=True)
    product_id = Column(String(64), ForeignKey("product.id"), nullable=False, index=True)
    kind = Column(String(16), nullable=False)
    caption = Column(Text, nullable=False)
    object_key = Column(Text, nullable=False)
    active = Column(Boolean, nullable=False, default=False)
    seed_key = Column(String(64))
    __table_args__ = (
        UniqueConstraint("shop_id", "seed_key"),
        CheckConstraint("kind IN ('image','video')"),
    )


class CustomerSession(Record, Base):
    __tablename__ = "customer_session"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    customer_id = Column(String(64), ForeignKey("customer.id"))
    # Server-derived customer identity or SHA-256 of an unguessable guest credential.
    owner_key = Column(String(80), nullable=False)
    title = Column(Text, nullable=False)
    updated_at = Column(DateTime, nullable=False, default=utcnow)
    __table_args__ = (Index("ix_customer_session_owner", "shop_id", "owner_key", "updated_at"),)


class CustomerTurn(Record, Base):
    __tablename__ = "customer_turn"
    session_id = Column(String(64), ForeignKey("customer_session.id"), nullable=False)
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    owner_key = Column(String(80), nullable=False)
    request_key = Column(String(64), nullable=False)
    question = Column(Text, nullable=False)
    current_id = Column(String(64))
    answer = Column(Text, nullable=False, default="")
    mode = Column(String(24), nullable=False, default="pending")
    evidence = Column(JSON, nullable=False, default=dict)
    metrics = Column(JSON, nullable=False, default=dict)
    __table_args__ = (
        UniqueConstraint("shop_id", "owner_key", "request_key"),
        Index("ix_customer_turn_session", "session_id", "created_at"),
    )


class AgentRun(Record, Base):
    __tablename__ = "agent_run"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    turn_id = Column(String(64), ForeignKey("customer_turn.id"), nullable=False, unique=True)
    status = Column(String(24), nullable=False)
    total_ms = Column(Integer, nullable=False)
    usage = Column(JSON, nullable=False, default=dict)
    context = Column(JSON, nullable=False, default=dict)
    __table_args__ = (Index("ix_agent_shop_created", "shop_id", "created_at"),)


class ToolCall(Record, Base):
    """One sanitized decision, tool invocation or confirmation in a run."""

    __tablename__ = "tool_call"
    run_id = Column(String(64), ForeignKey("agent_run.id"), nullable=False)
    ordinal = Column(Integer, nullable=False)
    step = Column(JSON, nullable=False)
    __table_args__ = (UniqueConstraint("run_id", "ordinal"),)


class ActionConfirmation(Record, Base):
    __tablename__ = "action_confirmation"
    run_id = Column(String(64), ForeignKey("agent_run.id"), nullable=False, unique=True)
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    customer_id = Column(String(64), ForeignKey("customer.id"), nullable=False)
    tool = Column(String(48), nullable=False)
    snapshot = Column(JSON, nullable=False)
    summary = Column(Text, nullable=False)
    action_hash = Column(String(64), nullable=False)
    status = Column(String(16), nullable=False, default="pending")
    expires_at = Column(DateTime, nullable=False)
    used_at = Column(DateTime)
    result = Column(Text, nullable=False, default="")
    # A confirmed request is itself the inbox record. No chat history is forwarded.
    reply = Column(Text, nullable=False, default="")
    replied_at = Column(DateTime)
    __table_args__ = (
        CheckConstraint("status IN ('pending','confirmed','dismissed','expired','stale')"),
        Index("ix_action_inbox", "shop_id", "tool", "status", "used_at"),
    )


class CustomerMemory(Record, Base):
    __tablename__ = "customer_memory"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    customer_id = Column(String(64), ForeignKey("customer.id"), nullable=False)
    preference = Column(Text, nullable=False)
    expires_at = Column(DateTime, nullable=False, index=True)
    __table_args__ = (UniqueConstraint("shop_id", "customer_id"),)


class Ticket(Record, Base):
    __tablename__ = "ticket"
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False)
    owner_key = Column(String(80), nullable=False)
    turn_id = Column(String(64), ForeignKey("customer_turn.id"), unique=True)
    action_id = Column(String(64), ForeignKey("action_confirmation.id"), unique=True)
    kind = Column(String(20), nullable=False)
    question = Column(Text, nullable=False)
    status = Column(String(16), nullable=False, default="open")
    assignee_id = Column(String(64), ForeignKey("app_user.id"))
    confirmed = Column(Boolean, nullable=False, default=False)
    reopened = Column(Boolean, nullable=False, default=False)
    updated_at = Column(DateTime, nullable=False, default=utcnow)
    __table_args__ = (
        Index("ix_ticket_queue", "shop_id", "status", "updated_at"),
        Index("ix_ticket_owner", "shop_id", "owner_key", "updated_at"),
        CheckConstraint("status IN ('open','active','waiting','resolved')"),
        CheckConstraint("kind IN ('unknown','negative','handoff','failure','return','exchange')"),
    )


class TicketMessage(Record, Base):
    __tablename__ = "ticket_message"
    ticket_id = Column(String(64), ForeignKey("ticket.id"), nullable=False)
    role = Column(String(16), nullable=False)
    actor_id = Column(String(80))
    text = Column(Text, nullable=False)
    event = Column(String(24), nullable=False)
    request_key = Column(String(64))
    digest = Column(String(64))
    __table_args__ = (
        UniqueConstraint("ticket_id", "request_key"),
        Index("ix_ticket_messages", "ticket_id", "created_at"),
    )


class Feedback(Record, Base):
    __tablename__ = "feedback"
    turn_id = Column(String(64), ForeignKey("customer_turn.id"), nullable=False, unique=True)
    rating = Column(String(8), nullable=False)
    reason = Column(Text, nullable=False, default="")
    updated_at = Column(DateTime, nullable=False, default=utcnow)
    __table_args__ = (CheckConstraint("rating IN ('up','down')"),)


class KnowledgeCandidate(Record, Base):
    __tablename__ = "knowledge_candidate"
    ticket_id = Column(String(64), ForeignKey("ticket.id"), nullable=False)
    shop_id = Column(String(64), ForeignKey("shop.id"), nullable=False, index=True)
    version = Column(Integer, nullable=False)
    title = Column(Text, nullable=False)
    text = Column(Text, nullable=False)
    product_id = Column(String(64), ForeignKey("product.id"))
    author_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    reviewer_id = Column(String(64), ForeignKey("app_user.id"))
    note = Column(Text, nullable=False, default="")
    status = Column(String(16), nullable=False, default="pending")
    excerpt_id = Column(String(64), ForeignKey("public_excerpt.id"), unique=True)
    updated_at = Column(DateTime, nullable=False, default=utcnow)
    __table_args__ = (
        UniqueConstraint("ticket_id", "version"),
        CheckConstraint("status IN ('pending','published','rejected','withdrawn')"),
    )


class CandidateReview(Record, Base):
    __tablename__ = "candidate_review"
    candidate_id = Column(
        String(64), ForeignKey("knowledge_candidate.id"), nullable=False, index=True
    )
    actor_id = Column(String(64), ForeignKey("app_user.id"), nullable=False)
    action = Column(String(24), nullable=False)
    note = Column(Text, nullable=False, default="")


class CandidateHit(Record, Base):
    __tablename__ = "candidate_hit"
    candidate_id = Column(String(64), ForeignKey("knowledge_candidate.id"), nullable=False)
    turn_id = Column(String(64), ForeignKey("customer_turn.id"), nullable=False, index=True)
    __table_args__ = (UniqueConstraint("candidate_id", "turn_id"),)


from . import eval_models, return_models  # noqa: F401 -- register tables with Base.metadata
