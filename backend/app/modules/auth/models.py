import uuid
from datetime import datetime

from fastapi_users_db_sqlalchemy import SQLAlchemyBaseUserTableUUID
from fastapi_users_db_sqlalchemy.generics import GUID
from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base

# Member check colors (v0.20): the palette household members pick from so the
# per-person completed checks on the covers view stay readable. Keys, not
# hex values — the frontend maps each key to a theme token; the backend only
# stores and echoes the choice. "green" matches the default look so picking
# it explicitly is the same as never choosing one.
MEMBER_COLORS = ("green", "blue", "purple", "rose", "amber", "teal")


class User(SQLAlchemyBaseUserTableUUID, Base):
    """User account. Table name and auth columns come from fastapi-users."""

    # fastapi-users declares id as a plain UUID under TYPE_CHECKING (not a
    # mapped column), which breaks SQLAlchemy expression typing (User.id == x,
    # User.id.in_(...)) for mypy while running correctly. Redeclare with the
    # real column — identical to the migration-created one — so joins and
    # filters type-check. Household (v0.8.0) is the first code to put User.id
    # in query expressions.
    id: Mapped[uuid.UUID] = mapped_column(GUID, primary_key=True, default=uuid.uuid4)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    # Household feature (v0.8.0): chips say "Sam", not an email. Nullable —
    # read paths fall back to the email local-part until set.
    display_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # Member check color (v0.20): one palette key per person, shown on their
    # completed checks across every household they are in. Nullable — unset
    # renders the default green check. One color per user, not per
    # membership: "Rob is blue" should read the same on every screen.
    color: Mapped[str | None] = mapped_column(String(16), nullable=True)


class RefreshToken(Base):
    """A server-issued refresh token, stored hashed. Rotated on every refresh."""

    __tablename__ = "refresh_token"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user.id", ondelete="CASCADE"), nullable=False, index=True
    )
    token_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Why the token stopped working — "rotated" (normal refresh), "logout",
    # or "reuse" (cascaded by reuse detection). Only "rotated" carries the
    # short replay grace (v0.15.1): legacy NULL rows are treated strictly.
    revoked_reason: Mapped[str | None] = mapped_column(String(16), nullable=True)
