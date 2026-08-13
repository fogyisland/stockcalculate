"""Verification script for Task 2 — round-trips every ingest output."""
import sys
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from factor_pipeline.db import query  # noqa: E402
from factor_pipeline.universe import compute_universe  # noqa: E402
from factor_pipeline.ingest import (  # noqa: E402
    ingest_lhb,
    ingest_margin,
    ingest_sector,
    ingest_capital_flow,
    ingest_us_futures,
    ingest_announcements,
    ingest_regulatory,
    ingest_market_sentiment,
)


def section(title):
    print(f"\n{'=' * 60}\n{title}\n{'=' * 60}")


def main():
    today = datetime.now()
    yesterday = today - timedelta(days=1)
    near = yesterday.strftime("%Y%m%d")  # for zt pool / announcements
    # Use a known historical trading date for LHB / margin / sector / futures
    # (endpoints don't retain very old data).
    past = "20240820"

    section("universe (week_start=Monday)")
    monday = (today - timedelta(days=today.weekday())).strftime("%Y-%m-%d")
    n_uni = compute_universe(monday)
    print(f"compute_universe({monday!r}) -> {n_uni}")
    rows = query(
        "SELECT COUNT(*) AS n, MIN(weekStart) AS min_ws, MAX(weekStart) AS max_ws FROM stockuniverse"
    )
    print("stock_universe total rows:", rows[0])

    section("ingest_lhb")
    n = ingest_lhb(past)
    print(f"ingest_lhb({past}) -> {n}")
    rows = query(
        "SELECT COUNT(*) AS n FROM regulatoryevent WHERE eventDate=%s AND eventType='lhb'",
        (past,),
    )
    print("regulatory rows on", past, "=", rows[0])

    section("ingest_margin (SH + SZ)")
    n = ingest_margin(past)
    print(f"ingest_margin({past}) -> {n}")
    rows = query(
        "SELECT COUNT(*) AS n FROM daily_factor_raw WHERE trade_date=%s AND factor_name LIKE 'margin_%%'",
        (past,),
    )
    print("daily_factor_raw margin rows =", rows[0])

    section("ingest_sector")
    n = ingest_sector(past)
    print(f"ingest_sector({past}) -> {n}")
    rows = query(
        "SELECT COUNT(*) AS n FROM daily_factor_raw WHERE trade_date=%s AND factor_name='sector_name'",
        (past,),
    )
    print("daily_factor_raw sector_name rows =", rows[0])

    section("ingest_capital_flow")
    n = ingest_capital_flow(past)
    print(f"ingest_capital_flow({past}) -> {n}  (0 expected if push2 proxied)")

    section("ingest_us_futures")
    n = ingest_us_futures(near)
    print(f"ingest_us_futures({near}) -> {n}")
    rows = query(
        "SELECT COUNT(*) AS n FROM daily_factor_raw "
        "WHERE factor_name LIKE 'us_futures_%%' AND trade_date=%s",
        (near,),
    )
    print("daily_factor_raw us_futures rows =", rows[0])

    section("ingest_announcements (with 15:30 cutoff)")
    n = ingest_announcements(near)
    print(f"ingest_announcements({near}) -> {n}")
    if n > 0:
        rows = query(
            "SELECT annType, sentimentImpact, COUNT(*) AS n FROM announcement "
            "WHERE annTime LIKE %s GROUP BY annType, sentimentImpact ORDER BY annType",
            (f"{near}%",),
        )
        for r in rows:
            print(dict(r))

    section("ingest_regulatory (cninfo category_jgcs_szsh)")
    n = ingest_regulatory(near)
    print(f"ingest_regulatory({near}) -> {n}")
    if n > 0:
        rows = query(
            "SELECT * FROM regulatoryevent WHERE eventType=%s AND eventDate=%s LIMIT 2",
            ("regulatory_letter", near),
        )
        for r in rows:
            print(dict(r))

    section("ingest_market_sentiment")
    n = ingest_market_sentiment(near)
    print(f"ingest_market_sentiment({near}) -> {n}")
    rows = query(
        "SELECT * FROM marketsentimentdaily WHERE tradeDate=%s", (near,)
    )
    for r in rows:
        print(dict(r))


if __name__ == "__main__":
    main()
