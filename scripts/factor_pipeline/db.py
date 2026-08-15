"""MySQL helper sharing the Prisma DB.

Prisma writes Node; Python uses pymysql directly to avoid the Prisma client
codegen round-trip from the data pipeline.

Column names follow Prisma's default camelCase (consistent with `User`,
`CollectionJob`, etc.), so SQL must use camelCase — not snake_case.
"""
import os
from contextlib import contextmanager

import pymysql
from pymysql.cursors import DictCursor

DB_CFG = {
    "host": os.environ.get("DB_HOST", "127.0.0.1"),
    "port": int(os.environ.get("DB_PORT", "3306")),
    "user": os.environ.get("DB_USER", "root"),
    "password": os.environ.get("DB_PASSWORD", "Admin909217"),
    "database": os.environ.get("DB_NAME", "stock_platform"),
    "charset": "utf8mb4",
}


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