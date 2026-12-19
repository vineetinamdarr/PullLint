from collections.abc import Generator

from sqlalchemy import Engine, create_engine, event, inspect, text
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.config import settings


class Base(DeclarativeBase):
    """Base declarative class for all SQLAlchemy ORM models."""


def build_engine(database_url: str) -> Engine:
    """Create a configured SQLAlchemy engine for SQLite or PostgreSQL."""
    is_sqlite = database_url.startswith("sqlite")
    connect_args = {"check_same_thread": False} if is_sqlite else {}
    engine = create_engine(
        database_url,
        connect_args=connect_args,
        pool_pre_ping=not is_sqlite,
        future=True,
    )
    if is_sqlite:
        @event.listens_for(engine, "connect")
        def _enable_sqlite_foreign_keys(dbapi_connection, _connection_record) -> None:
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.close()
    return engine


engine = build_engine(settings.database_url)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, class_=Session)


def _apply_additive_migrations(target_engine: Engine) -> None:
    """Ensure columns added after v1.0.0 exist on pre-existing SQLite/Postgres DBs."""
    inspector = inspect(target_engine)
    existing_tables = set(inspector.get_table_names())
    is_sqlite = target_engine.dialect.name == "sqlite"
    bool_true = "1" if is_sqlite else "TRUE"
    bool_false = "0" if is_sqlite else "FALSE"

    migrations: dict[str, list[tuple[str, str]]] = {
        "reviews": [
            ("policy_yaml", "TEXT"),
            ("policy_passed", f"BOOLEAN NOT NULL DEFAULT {bool_true}"),
            ("fail_on_risk_score", "INTEGER"),
        ],
        "review_findings": [
            ("fingerprint", "VARCHAR(64) NOT NULL DEFAULT ''"),
            ("is_suppressed", f"BOOLEAN NOT NULL DEFAULT {bool_false}"),
            ("suppression_reason", "TEXT"),
        ],
    }

    with target_engine.begin() as conn:
        for table_name, columns in migrations.items():
            if table_name not in existing_tables:
                continue
            present = {col["name"] for col in inspector.get_columns(table_name)}
            for col_name, col_ddl in columns:
                if col_name not in present:
                    conn.execute(text(f"ALTER TABLE {table_name} ADD COLUMN {col_name} {col_ddl}"))


def init_db() -> None:
    """Create database tables and apply lightweight additive migrations."""
    from app import models  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _apply_additive_migrations(engine)


def get_db() -> Generator[Session, None, None]:
    """Yield a scoped SQLAlchemy session per request."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
