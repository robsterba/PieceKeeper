import uuid
from datetime import date, datetime

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base

STATUS_UNOPENED = "unopened"
STATUS_IN_PROGRESS = "in_progress"
STATUS_COMPLETED = "completed"
STATUS_LENT_OUT = "lent_out"
STATUS_TRADED_AWAY = "traded_away"
STATUS_WISHLIST = "wishlist"

ITEM_STATUSES = (
    STATUS_UNOPENED,
    STATUS_IN_PROGRESS,
    STATUS_COMPLETED,
    STATUS_LENT_OUT,
    STATUS_TRADED_AWAY,
    STATUS_WISHLIST,
)


class CollectionItem(Base):
    """A workspace's owned (or wished-for) copy of a catalog puzzle."""

    __tablename__ = "collection_item"
    __table_args__ = (
        CheckConstraint(
            "status IN ('unopened', 'in_progress', 'completed', 'lent_out', "
            "'traded_away', 'wishlist')",
            name="ck_collection_item_status",
        ),
        CheckConstraint("missing_pieces >= 0", name="ck_collection_item_missing_pieces"),
        CheckConstraint(
            "(status = 'lent_out') = (borrower IS NOT NULL)",
            name="ck_collection_item_borrower_with_lent_out",
        ),
        CheckConstraint(
            "difficulty_rating IS NULL OR difficulty_rating BETWEEN 1 AND 5",
            name="ck_collection_item_difficulty_rating",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("workspace.id", ondelete="CASCADE"), nullable=False, index=True
    )
    puzzle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("puzzle.id", ondelete="RESTRICT"), nullable=False, index=True
    )
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_UNOPENED)
    storage_location: Mapped[str | None] = mapped_column(String(200), nullable=True)
    missing_pieces: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # Retired (v0.16): replaced by per-member ItemRating rows. The column
    # stays (hidden, unused by the app) so historic data is never lost.
    difficulty_rating: Mapped[int | None] = mapped_column(Integer, nullable=True)
    borrower: Mapped[str | None] = mapped_column(String(200), nullable=True)
    lent_out_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    # The permanent completion record (v0.24): set the first time the item
    # reaches completed (logged or manual), never cleared by later moves.
    # Status answers "where is it now"; this answers "did we ever finish".
    completed_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    notes: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class Tag(Base):
    """Workspace-scoped free-form tag (filter key, not shared across tenants)."""

    __tablename__ = "tag"
    __table_args__ = (UniqueConstraint("workspace_id", "name", name="uq_tag_workspace_name"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    workspace_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("workspace.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(60), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class TagLink(Base):
    """Many-to-many between collection items and tags."""

    __tablename__ = "tag_link"
    __table_args__ = (Index("ix_tag_link_item_id", "item_id"),)

    tag_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("tag.id", ondelete="CASCADE"), primary_key=True
    )
    item_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("collection_item.id", ondelete="CASCADE"), primary_key=True
    )


class ItemRating(Base):
    """One member's enjoyment rating of a puzzle (v0.16).

    Private per member — the household analog of completion times: the
    shared catalog shows what was puzzled, ratings stay personal unless a
    future opt-in says otherwise. Upsert by (user_id, item_id): the latest
    opinion wins.
    """

    __tablename__ = "item_rating"
    __table_args__ = (
        UniqueConstraint("user_id", "item_id", name="uq_item_rating_user_item"),
        CheckConstraint("rating BETWEEN 1 AND 5", name="ck_item_rating_range"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    item_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("collection_item.id", ondelete="CASCADE"), nullable=False, index=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), nullable=False
    )
    rating: Mapped[int] = mapped_column(Integer, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )
