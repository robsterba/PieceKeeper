"""Refresh rotation grace (v0.15.1): record why a token was revoked.

Only tokens revoked by rotation carry the short replay grace; logout and
reuse-detection revocations are strict. Legacy rows keep NULL and are
treated as strict.

Revision ID: 0010
Revises: 0009
Create Date: 2026-12-13
"""

import sqlalchemy as sa

from alembic import op

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column(
        "refresh_token",
        sa.Column("revoked_reason", sa.String(length=16), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("refresh_token", "revoked_reason")
