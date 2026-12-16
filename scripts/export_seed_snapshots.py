"""Export current MySQL business rows into gzipped JSON seed snapshots.

The platform's admin initialization page ("数据初始化") can restore the
databases' reference/business data on a fresh deployment. Static definitions
(RBAC, factor catalog) and data-directory artifacts (models, universe,
backtests) are rebuilt by the page itself; collected rows that only exist in
the current MySQL database (announcements, regulatory events, market
sentiment, factor values) are captured here as point-in-time seed snapshots.

Usage:
    python scripts/export_seed_snapshots.py

Output:
    platform/prisma/seed-snapshots/*.json.gz
"""
from __future__ import annotations

import gzip
import json
import sys
from datetime import date, datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from factor_pipeline.db import query  # noqa: E402

OUTPUT_DIR = REPO_ROOT / "platform" / "prisma" / "seed-snapshots"

SNAPSHOTS: list[tuple[str, str]] = [
    (
        "announcements.json.gz",
        "SELECT annId, code, annTime, annType, title, summary, "
        "sentimentImpact, timeImputed, createdAt "
        "FROM announcement ORDER BY annId",
    ),
    (
        "regulatory-events.json.gz",
        "SELECT eventId, code, eventType, eventDate, description, source, createdAt "
        "FROM regulatoryevent ORDER BY eventId",
    ),
    (
        "market-sentiment-daily.json.gz",
        "SELECT tradeDate, limitUpCount, limitDownCount, consecutiveMax, blastRate, "
        "yesterdayLuAvgRet, monitorListCount, createdAt "
        "FROM marketsentimentdaily ORDER BY tradeDate",
    ),
    (
        "daily-factors.json.gz",
        "SELECT tradeDate, code, factorName, factorValue, factorZscore "
        "FROM dailyfactor ORDER BY tradeDate, code, factorName",
    ),
]


def _serialize(value: object) -> object:
    if isinstance(value, (datetime, date)):
        return value.isoformat(timespec="milliseconds")
    return value


def export_snapshot(filename: str, sql: str) -> int:
    rows = query(sql)
    normalized = [
        {key: _serialize(value) for key, value in row.items()} for row in rows
    ]
    payload = json.dumps(
        normalized,
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    compressed = gzip.compress(payload, compresslevel=9, mtime=0)
    target = OUTPUT_DIR / filename
    target.write_bytes(compressed)
    print(
        f"{filename}: {len(normalized)} rows, "
        f"{len(payload)} bytes -> {len(compressed)} bytes"
    )
    return len(normalized)


def main() -> int:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    total = 0
    for filename, sql in SNAPSHOTS:
        total += export_snapshot(filename, sql)
    print(f"seed snapshots exported: {total} rows -> {OUTPUT_DIR}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
