"""Migrate the same DATABASE_URL as the API, without storing credentials in ini."""

from alembic import context

from app import models
from app.db import engine


def run_migrations() -> None:
    metadata = models.Base.metadata
    if context.is_offline_mode():
        context.configure(url=engine.url, target_metadata=metadata, literal_binds=True)
        with context.begin_transaction():
            context.run_migrations()
    else:
        with engine.connect() as connection:
            context.configure(connection=connection, target_metadata=metadata)
            with context.begin_transaction():
                context.run_migrations()


run_migrations()
