"""Multi-puzzle packages: pack columns and split barcode uniqueness

One retail box can hold several distinct puzzles (a 4-pack of 500s, or a
mixed 1000 + 2x500 set). Members are sibling catalog rows sharing the box
facts (barcode, image, brand, title), each with its own piece count and an
optional label ("Cow", "Lighthouse"). NULL pack_index everywhere else: a
normal single-puzzle box, which stays the overwhelming majority.

Uniqueness relaxes from one-row-per-barcode to: one single row per
barcode, and one member row per (barcode, pack_index). Everything
downstream (items, completions, timers, stats, loans) already treats an
item as one puzzle, so a pack is simply N items.

Revision ID: 0013
Revises: 0012
Create Date: 2026-12-27
"""

# Hand-written migration: line length is not enforced here.
# ruff: noqa: E501

import sqlalchemy as sa

from alembic import op

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column("puzzle", sa.Column("pack_index", sa.Integer(), nullable=True))
    op.add_column("puzzle", sa.Column("pack_size", sa.Integer(), nullable=True))
    op.add_column("puzzle", sa.Column("pack_label", sa.String(length=200), nullable=True))
    op.drop_index("uq_puzzle_barcode", table_name="puzzle")
    op.create_index(
        "uq_puzzle_barcode_single",
        "puzzle",
        ["barcode"],
        unique=True,
        postgresql_where=sa.text("barcode IS NOT NULL AND pack_index IS NULL"),
    )
    op.create_index(
        "uq_puzzle_pack_member",
        "puzzle",
        ["barcode", "pack_index"],
        unique=True,
        postgresql_where=sa.text("barcode IS NOT NULL AND pack_index IS NOT NULL"),
    )


def downgrade() -> None:
    # Existing pack members cannot collapse under one-row-per-barcode; the
    # columns go away and any pack rows must be removed first by hand.
    op.drop_index("uq_puzzle_pack_member", table_name="puzzle")
    op.drop_index("uq_puzzle_barcode_single", table_name="puzzle")
    op.create_index(
        "uq_puzzle_barcode",
        "puzzle",
        ["barcode"],
        unique=True,
        postgresql_where=sa.text("barcode IS NOT NULL"),
    )
    op.drop_column("puzzle", "pack_label")
    op.drop_column("puzzle", "pack_size")
    op.drop_column("puzzle", "pack_index")
