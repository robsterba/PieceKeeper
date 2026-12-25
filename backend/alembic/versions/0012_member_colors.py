"""Member check colors (v0.20): one palette key per user.

Nullable — unset keeps the default green completed check. Keys only; the
frontend maps them to theme tokens, so the palette can grow without a
further migration.

Revision ID: 0012
Revises: 0011
Create Date: 2026-12-20
"""

import sqlalchemy as sa

from alembic import op

revision: str = "0012"
down_revision: str | None = "0011"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column("user", sa.Column("color", sa.String(length=16), nullable=True))


def downgrade() -> None:
    op.drop_column("user", "color")
