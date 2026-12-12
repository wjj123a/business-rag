"""Isolate registered workspaces and publish their bundled samples after indexing."""

import sqlalchemy as sa
from alembic import op

revision = "0003"
down_revision = "0002"
branch_labels = None
depends_on = None


def upgrade():
    # Existing users and shops stay together in the original (NULL) workspace.
    for table in ("app_user", "shop"):
        op.add_column(table, sa.Column("workspace_id", sa.String(64), nullable=True))
        op.create_index(f"ix_{table}_workspace_id", table, ["workspace_id"])
    op.add_column(
        "ingest_job",
        sa.Column("auto_publish", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade():
    # Older releases treat every administrator as global.
    for table in ("app_user", "shop"):
        if op.get_bind().scalar(
            sa.text(f"SELECT count(*) FROM {table} WHERE workspace_id IS NOT NULL")
        ):
            raise RuntimeError(
                "Cannot remove workspace isolation while registered workspaces exist"
            )
    op.drop_column("ingest_job", "auto_publish")
    for table in ("app_user", "shop"):
        op.drop_index(f"ix_{table}_workspace_id", table_name=table)
        op.drop_column(table, "workspace_id")
