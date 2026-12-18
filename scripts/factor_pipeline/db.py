"""MySQL helper sharing the Prisma DB.

Prisma writes Node; Python uses pymysql directly to avoid the Prisma client
codegen round-trip from the data pipeline.

Column names follow Prisma's default camelCase (consistent with `User`,
`CollectionJob`, etc.), so SQL must use camelCase — not snake_case.
"""
import os
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import unquote, urlparse

import pymysql
from pymysql.cursors import DictCursor


def _load_db_cfg() -> dict:
    host = os.environ.get("DB_HOST", "")
    port = os.environ.get("DB_PORT", "")
    user = os.environ.get("DB_USER", "")
    password = os.environ.get("DB_PASSWORD")
    database = os.environ.get("DB_NAME", "")

    if password is None:
        db_url = os.environ.get("DATABASE_URL", "")
        if not db_url:
            env_file = Path(__file__).resolve().parents[2] / "platform" / ".env"
            if env_file.is_file():
                for line in env_file.read_text(encoding="utf-8").splitlines():
                    s = line.strip()
                    if s.startswith("DATABASE_URL="):
                        db_url = s.split("=", 1)[1].strip().strip('"').strip("'")
                        break
        if db_url:
            parsed = urlparse(db_url)
            host = host or (parsed.hostname or "127.0.0.1")
            port = port or str(parsed.port or 3306)
            user = user or unquote(parsed.username or "root")
            password = unquote(parsed.password or "")
            database = database or parsed.path.lstrip("/")

    if password is None:
        raise RuntimeError("DB_PASSWORD or DATABASE_URL must be set")

    return {
        "host": host or "127.0.0.1",
        "port": int(port or "3306"),
        "user": user or "root",
        "password": password,
        "database": database or "stock_platform",
        "charset": "utf8mb4",
        "connect_timeout": 10,
        "read_timeout": 30,
        "write_timeout": 30,
    }


DB_CFG = _load_db_cfg()


@contextmanager
def get_conn():
    conn = pymysql.connect(cursorclass=DictCursor, **DB_CFG)
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def execute(sql: str, params: tuple = ()) -> None:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)


def executemany(sql: str, params_list: list) -> None:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.executemany(sql, params_list)


def query(sql: str, params: tuple = ()) -> list[dict]:
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(sql, params)
            return list(cur.fetchall())


def query_one(sql: str, params: tuple = ()) -> dict | None:
    rows = query(sql, params)
    return rows[0] if rows else None


def write_factor(trade_date: str, code: str, factor_name: str, value, zscore=None) -> None:
    """Idempotent UPSERT of one (tradeDate, code, factorName) row into ``dailyfactor``.

    Thin helper added in Task 3 so factor-write call sites stay readable
    instead of repeating the ``INSERT ... ON DUPLICATE KEY UPDATE`` SQL
    each time. Existing call sites in ``ingest.py`` use ``executemany``
    with the full SQL because they batch by hundreds; this helper is for
    single-row writes (sentiment factors per stock-day from the guba
    pipeline). CamelCase column names match the Prisma schema.
    """
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """INSERT INTO dailyfactor
                      (tradeDate, code, factorName, factorValue, factorZscore)
                   VALUES (%s, %s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE
                      factorValue  = VALUES(factorValue),
                      factorZscore = VALUES(factorZscore)""",
                (trade_date, code, factor_name, value, zscore),
            )