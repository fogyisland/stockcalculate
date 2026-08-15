"""Verification harness for Defect 1 (inverted time logic).

Drives ``ingest_announcements`` with a synthetic DataFrame that contains
a row with a genuine intraday timestamp (e.g. 09:30). Demonstrates that
the row is now KEPT with its true annTime, not dropped.

Runs in isolation (no reliance on the live akshare endpoint).
"""
import sys
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent.parent))
import pandas as pd

from factor_pipeline.db import execute, query
from factor_pipeline import ingest


# Use a dedicated test date ('20260901') so the pre-clean
# `DELETE WHERE annId LIKE 'em_20260901_%'` doesn't conflict with prior
# or concurrent live ingests.
TEST_DATE = "20260901"


def main():
    synthetic = pd.DataFrame(
        [
            {
                "代码": "999901",
                "名称": "Tester",
                "公告标题": "Morning announcement (intraday 09:30)",
                "公告时间": "2026-09-01 09:30:00",
                "公告日期": "2026-09-01",
            },
            {
                "代码": "999902",
                "名称": "Tester",
                "公告标题": "Afternoon announcement (intraday 14:00)",
                "公告时间": "2026-09-01 14:00:00",
                "公告日期": "2026-09-01",
            },
            {
                "代码": "999903",
                "名称": "Tester2",
                "公告标题": "Post-close with timestamp (15:35)",
                "公告时间": "2026-09-01 15:35:00",
                "公告日期": "2026-09-01",
            },
            {
                "代码": "999904",
                "名称": "Tester3",
                "公告标题": "Date-only (no per-row time)",
                "公告时间": "2026-09-01",
                "公告日期": "2026-09-01",
            },
        ]
    )

    # Wipe any prior test rows for this test date.
    execute(
        "DELETE FROM announcement WHERE annId LIKE %s",
        (f"em_{TEST_DATE}_%",),
    )

    # Stub out the upstream call so we don't hit akshare.
    with patch.object(ingest.ak, "stock_notice_report", return_value=synthetic):
        n = ingest.ingest_announcements(TEST_DATE)

    print(f"ingest_announcements returned: {n}")

    # Inspect what landed
    rows = query(
        "SELECT annId, code, annTime, timeImputed, summary "
        "FROM announcement "
        f"WHERE annId LIKE %s "
        "ORDER BY annTime",
        (f"em_{TEST_DATE}_%",),
    )
    for r in rows:
        print(r)

    # Assertions
    assert len(rows) == 4, f"expected 4 rows (no drops), got {len(rows)}"

    # Count intraday rows (those with non-imputed times)
    intraday_rows = [r for r in rows if not r["timeImputed"]]
    assert len(intraday_rows) == 3, (
        f"expected 3 intraday rows (morning, afternoon, post-close), "
        f"got {len(intraday_rows)}"
    )
    # Each intraday row should preserve its true annTime verbatim.
    expected_intraday_times = {
        "999901": "2026-09-01 09:30:00",
        "999902": "2026-09-01 14:00:00",
        "999903": "2026-09-01 15:35:00",
    }
    for r in intraday_rows:
        assert r["annTime"] == expected_intraday_times[r["code"]], (
            f"intraday row {r['code']} should have annTime="
            f"{expected_intraday_times[r['code']]}, got {r['annTime']}"
        )

    # The date-only row should be imputed to T+1 at 15:30 with timeImputed=1.
    imputed_rows = [r for r in rows if r["timeImputed"]]
    assert len(imputed_rows) == 1, f"expected 1 imputed row, got {len(imputed_rows)}"
    assert imputed_rows[0]["annTime"] == "2026-09-02 15:30:00", (
        f"imputed row should land on T+1 15:30, got {imputed_rows[0]['annTime']}"
    )

    # No summary column should carry the round-1 marker.
    for r in rows:
        assert not (r["summary"] or "").startswith("date-imputed"), (
            f"summary must not carry marker; got {r['summary']}"
        )

    print("DEFECT 1 FIX VERIFIED: intraday rows retained with true annTime; "
          "date-only rows imputed to T+1 with timeImputed=True; "
          "summary is clean.")

    # Cleanup test rows
    execute(
        "DELETE FROM announcement WHERE annId LIKE %s",
        (f"em_{TEST_DATE}_%",),
    )


if __name__ == "__main__":
    main()

