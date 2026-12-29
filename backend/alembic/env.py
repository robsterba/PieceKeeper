import asyncio
from logging.config import fileConfig

from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context
from app.core.config import get_settings
from app.core.db import Base

# Every module's models must register on Base.metadata before target_metadata
# is captured below — hand-written migrations don't need it, but
# `alembic revision --autogenerate` diffs against this metadata and would
# otherwise emit DROP TABLE for any module missing from this list.
from app.modules.auth import models as _auth_models  # noqa: F401
from app.modules.catalog import models as _catalog_models  # noqa: F401
from app.modules.collection import models as _collection_models  # noqa: F401
from app.modules.completions import models as _completions_models  # noqa: F401
from app.modules.feedback import models as _feedback_models  # noqa: F401
from app.modules.msp import models as _msp_models  # noqa: F401
from app.modules.recommendations import models as _recommendations_models  # noqa: F401
from app.modules.sharing import models as _sharing_models  # noqa: F401
from app.modules.timers import models as _timers_models  # noqa: F401
from app.modules.workspace import models as _workspace_models  # noqa: F401

config = context.config
if config.config_file_name is not None:
    # disable_existing_loggers defaults to True, which silently disables
    # every logger that already exists (e.g. the app's, when the api
    # entrypoint migrates before serving, or module loggers during tests).
    fileConfig(config.config_file_name, disable_existing_loggers=False)

config.set_main_option("sqlalchemy.url", get_settings().database_url)

target_metadata = Base.metadata


def run_migrations_offline() -> None:
    """Run migrations in 'offline' mode (emit SQL to stdout)."""
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )
    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    context.configure(connection=connection, target_metadata=target_metadata)
    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    connectable = async_engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)
    await connectable.dispose()


def run_migrations_online() -> None:
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
