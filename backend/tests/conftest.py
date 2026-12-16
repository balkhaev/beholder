"""Isolate each integration test in its own PostgreSQL schema."""

import os
from collections.abc import Iterator
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Engine, make_url
from sqlalchemy.orm import Session, sessionmaker

# Production config may require this at import time. The app test route
# dependencies are overridden with a schema-isolated test session below.
test_database_url = os.environ.get("BEHOLDER_TEST_DATABASE_URL")
os.environ.setdefault(
    "DATABASE_URL", test_database_url or "postgresql+psycopg://localhost/beholder_test"
)

from app.db import Base, get_db
from app.main import app
from app.models import Adventurer, Item
from fastapi.testclient import TestClient


@pytest.fixture(scope="session")
def postgres_url() -> str:
    if not test_database_url:
        pytest.fail(
            "Set BEHOLDER_TEST_DATABASE_URL to an explicit PostgreSQL test database; "
            "SQLite cannot exercise PostgreSQL row locks.",
            pytrace=False,
        )
    parsed = make_url(test_database_url)
    if parsed.get_backend_name() != "postgresql":
        pytest.fail("The backend integration tests require PostgreSQL.", pytrace=False)
    return parsed.set(drivername="postgresql+psycopg").render_as_string(hide_password=False)


@pytest.fixture()
def schema_engine(postgres_url: str) -> Iterator[Engine]:
    admin = create_engine(postgres_url)
    schema = f"beholder_test_{uuid4().hex}"
    with admin.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    engine = create_engine(
        postgres_url,
        # No fallback to public: fixtures and reads must stay in this schema.
        connect_args={"options": f"-csearch_path={schema}"},
    )
    try:
        Base.metadata.create_all(engine)
        yield engine
    finally:
        engine.dispose()
        try:
            with admin.begin() as conn:
                conn.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
        finally:
            admin.dispose()


@pytest.fixture()
def session_factory(schema_engine: Engine) -> sessionmaker[Session]:
    factory = sessionmaker(schema_engine, expire_on_commit=False)
    with factory.begin() as db:
        db.add_all(
            [
                Adventurer(id=1, name="Ayla", character_class="fighter", gold_pieces=100),
                Adventurer(id=2, name="Sorrel", character_class="wizard", gold_pieces=100),
                Adventurer(id=3, name="Nyx", character_class="rogue", gold_pieces=5),
                Item(id=1, name="Potion", category="potion", price_gp=7, stock=12),
                Item(id=2, name="Scroll", category="scroll", price_gp=35, stock=5),
                Item(id=3, name="Torch", category="gear", price_gp=7, stock=1),
                Item(id=4, name="Sold out", category="gear", price_gp=1, stock=0),
            ]
        )
    return factory


@pytest.fixture()
def client(session_factory: sessionmaker[Session]) -> Iterator[TestClient]:
    def override() -> Iterator[Session]:
        with session_factory() as db:
            yield db

    app.dependency_overrides[get_db] = override
    try:
        with TestClient(app, raise_server_exceptions=False) as test_client:
            yield test_client
    finally:
        app.dependency_overrides.pop(get_db, None)
