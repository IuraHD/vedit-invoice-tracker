import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path

from .domain import working_days

DEFAULT_DB = Path(__file__).resolve().parents[1] / "data" / "vedit.sqlite3"
MIGRATIONS = Path(__file__).resolve().parent / "migrations"


def database_path() -> Path:
    return Path(os.environ.get("VEDIT_DB_PATH", DEFAULT_DB))


@contextmanager
def connect(path: str | Path):
    connection = sqlite3.connect(path, timeout=10, isolation_level=None)
    try:
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.create_function("working_days", 2, working_days, deterministic=True)
        yield connection
    finally:
        connection.close()


@contextmanager
def transaction(connection: sqlite3.Connection, *, write: bool = True):
    connection.execute("BEGIN IMMEDIATE" if write else "BEGIN")
    try:
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise


def migrate(path: str | Path) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with connect(path) as connection, transaction(connection):
        connection.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, filename TEXT NOT NULL)"
        )
        applied = {row[0] for row in connection.execute("SELECT version FROM schema_migrations")}
        for file in sorted(MIGRATIONS.glob("*.sql")):
            version = int(file.name.split("_", 1)[0])
            if version in applied:
                continue
            statement = ""
            for line in file.read_text(encoding="utf-8").splitlines(keepends=True):
                statement += line
                if sqlite3.complete_statement(statement):
                    connection.execute(statement)
                    statement = ""
            if statement.strip():
                raise RuntimeError(f"Unterminated migration statement in {file.name}")
            connection.execute("INSERT INTO schema_migrations VALUES (?, ?)", (version, file.name))
