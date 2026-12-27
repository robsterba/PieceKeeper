"""The permanent completion record: collection_item.completed_at

Status is one field carrying two facts — progress (unopened → in
progress → completed) and possession (on shelf / lent out / traded
away / wishlist). Trading away overwrote the progress fact, so a
puzzle that was solved and then given away read as if it had never
been completed. completed_at pins the progress fact permanently: set
the first time an item reaches completed, never cleared by any later
status move. The covers-grid checks key off it, so the colored
per-member checks survive a trade-away.

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-28
"""

# Hand-written migration: line length is not enforced here.
# ruff: noqa: E501

import sqlalchemy as sa

from alembic import op

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column("collection_item", sa.Column("completed_at", sa.Date(), nullable=True))
    # Backfill, from the best evidence each row has. Items with logged
    # completions get their earliest solve date. Items sitting at
    # status='completed' with no logged completion have only the manual
    # status flip as a witness — approximate with the last touch.
    # (Traded-away items that were completed manually but never logged
    # are unrecoverable: nothing recorded the fact.)
    op.execute(
        """
        UPDATE collection_item AS ci
        SET completed_at = sub.first_date
        FROM (
            SELECT item_id, MIN(finished_at) AS first_date
            FROM completion
            GROUP BY item_id
        ) AS sub
        WHERE ci.id = sub.item_id
        """
    )
    op.execute(
        """
        UPDATE collection_item
        SET completed_at = (updated_at AT TIME ZONE 'UTC')::date
        WHERE status = 'completed' AND completed_at IS NULL
        """
    )


def downgrade() -> None:
    op.drop_column("collection_item", "completed_at")
