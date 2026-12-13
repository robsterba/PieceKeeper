"""MySpeedPuzzling import (v0.15): per-user token link and completion provenance.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-13
"""

# Hand-written migration: line length is not enforced here.
# ruff: noqa: E501

import sqlalchemy as sa

from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "msp_link",
        sa.Column("id", sa.dialects.postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column(
            "user_id",
            sa.dialects.postgresql.UUID(as_uuid=True),
            sa.ForeignKey("user.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("token", sa.String(length=80), nullable=False),
        sa.Column("account_name", sa.String(length=200), nullable=True),
        sa.Column(
            "linked_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("last_import_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_msp_link_user_id", "msp_link", ["user_id"])
    op.create_unique_constraint("uq_msp_link_user_id", "msp_link", ["user_id"])

    op.add_column("completion", sa.Column("msp_time_id", sa.String(length=64), nullable=True))
    # NULLs stay unrestricted (Postgres treats them as distinct): every
    # manually logged completion carries NULL; one row per imported result.
    op.create_unique_constraint(
        "uq_completion_user_msp_time", "completion", ["user_id", "msp_time_id"]
    )


def downgrade() -> None:
    op.drop_constraint("uq_completion_user_msp_time", "completion", type_="unique")
    op.drop_column("completion", "msp_time_id")
    op.drop_constraint("uq_msp_link_user_id", "msp_link", type_="unique")
    op.drop_index("ix_msp_link_user_id", table_name="msp_link")
    op.drop_table("msp_link")
