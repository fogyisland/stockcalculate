"""流动性 Top 1000 股票池(周刷新)。

Computes 20-day average turnover per stock from ``data/daily/<code>.parquet``,
ranks descending, and writes the top 1000 into MySQL ``StockUniverse``. Aware
that the parquet 'code' column carries prefixes like ``sz.000001``; the
universe table stores the bare 6-digit code matching ``factorcatalog.factorName``
and downstream prisma tables.
"""
from __future__ import annotations

import sys
from datetime import datetime, timedelta
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent))

from factor_pipeline.db import executemany, query  # noqa: E402

PARQUET_DIR = Path(__file__).parent.parent.parent / "data" / "daily"
STOCK_LIST_CSV = PARQUET_DIR.parent / "stock_list.csv"

# Loaded once on first call; reloaded by callers who want a fresh map via
# ``_load_name_map(force=True)``.
_NAME_MAP: dict[str, str] | None = None


def _load_name_map() -> dict[str, str]:
    """Return {6-digit code: short name}. Memoised at module level."""
    global _NAME_MAP
    if _NAME_MAP is not None:
        return _NAME_MAP
    if not STOCK_LIST_CSV.exists():
        _NAME_MAP = {}
        return _NAME_MAP
    df = pd.read_csv(STOCK_LIST_CSV, dtype={"code": str})
    _NAME_MAP = dict(zip(df["code"], df["name"]))
    return _NAME_MAP


def _bare_code(code: str) -> str:
    """``sz.000001`` / ``sh.600000`` -> ``000001`` / ``600000``."""
    if "." in code:
        return code.split(".")[-1]
    return code.zfill(6)


def compute_universe(week_start: str) -> int:
    """Compute and persist the top 1000 most-traded A-shares for ``week_start``.

    ``week_start`` is the Monday of the week, formatted as ``YYYY-MM-DD``.
    Returns the number of rows written.
    """
    name_map = _load_name_map()

    rows: list[tuple[str, str, str, float]] = []
    for p in PARQUET_DIR.glob("*.parquet"):
        # Skip control files written by the fetcher.
        if p.stem.startswith("_"):
            continue
        try:
            df = pd.read_parquet(p, columns=["code", "close", "volume"]).tail(20)
        except Exception:  # noqa: BLE001
            continue
        if len(df) < 20:
            continue
        if "close" not in df.columns or "volume" not in df.columns:
            continue
        avg_amt = float((df["close"] * df["volume"]).mean())
        if pd.isna(avg_amt):
            continue
        code = _bare_code(str(df["code"].iloc[-1]))
        rows.append((code, name_map.get(code, ""), avg_amt, p.stem))

    rows.sort(key=lambda x: x[2], reverse=True)
    top = rows[:1000]

    payload = [
        (week_start, code, name, amt, rank + 1)
        for rank, (code, name, amt, _stem) in enumerate(top)
    ]

    executemany(
        """INSERT INTO stockuniverse
              (weekStart, code, name, avgAmt20d, rankInUniverse)
           VALUES (%s, %s, %s, %s, %s)
           ON DUPLICATE KEY UPDATE
              name = VALUES(name),
              avgAmt20d = VALUES(avgAmt20d),
              rankInUniverse = VALUES(rankInUniverse)""",
        payload,
    )
    return len(payload)


if __name__ == "__main__":
    today = datetime.now()
    monday = (today - timedelta(days=today.weekday())).strftime("%Y-%m-%d")
    n = compute_universe(monday)
    print(f"Universe computed: {n} stocks (week_start={monday})")
    sample = query(
        "SELECT * FROM stockuniverse ORDER BY rankInUniverse LIMIT 3"
    )
    for r in sample:
        print(dict(r))
