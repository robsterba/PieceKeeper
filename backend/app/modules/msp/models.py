import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base


class MspLink(Base):
    """A user's MySpeedPuzzling personal access token (settings page).

    The token is the user's own credential for their own MSP data — it
    grants read (and write) access to that account, so it is stored only
    for the linking user and never returned in full by the API (a masked
    preview is served instead). One link per user.
    """

    __tablename__ = "msp_link"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), nullable=False, unique=True, index=True
    )
    token: Mapped[str] = mapped_column(String(80), nullable=False)
    # Display label from GET /api/v1/me (name, else the player code).
    account_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    linked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    last_import_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
