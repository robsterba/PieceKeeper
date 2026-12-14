"""Personal puzzle ratings (v0.16): one enjoyment rating per member per item.

Replaces the shared difficulty_rating field in the app (the column stays in
the database, unused). Upsert semantics: unique (user_id, item_id), the
latest opinion wins.

Revision ID: 0011
Revises: 0010
Create Date: 2026-12-13
"""

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

from alembic import op

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "item_rating",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "item_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("collection_item.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("user.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("rating", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column(
            "updated_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint("user_id", "item_id", name="uq_item_rating_user_item"),
        sa.CheckConstraint("rating BETWEEN 1 AND 5", name="ck_item_rating_range"),
    )
    op.create_index(op.f("ix_item_rating_item_id"), "item_rating", ["item_id"])
    op.create_index(op.f("ix_item_rating_user_id"), "item_rating", ["user_id"])


def downgrade() -> None:
    op.drop_index(op.f("ix_item_rating_user_id"), table_name="item_rating")
    op.drop_index(op.f("ix_item_rating_item_id"), table_name="item_rating")
    op.drop_table("item_rating")
