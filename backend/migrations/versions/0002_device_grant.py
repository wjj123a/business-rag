"""One-time browser enrollment and expiring browser approvals."""

import sqlalchemy as sa
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "device_grant",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("issuer_id", sa.String(64), sa.ForeignKey("app_user.id"), nullable=False),
        sa.Column("digest", sa.String(64), nullable=False, unique=True),
        sa.Column("activated_at", sa.DateTime()),
        sa.Column("expires_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_device_grant_expires_at", "device_grant", ["expires_at"])


def downgrade():
    op.drop_table("device_grant")
