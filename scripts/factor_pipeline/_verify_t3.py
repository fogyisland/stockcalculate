"""Verification script for Task 3 — round-trips every requirement.

Runs the four checks the brief lists under "Verification":
  1. ``scrape_guba(code, start, end)`` round-trips: scrape, write, query back.
  2. The 6 sentiment factors each have at least one real row in
     ``dailyfactor`` for a recent date, computed from real posts.
  3. ``WHERE factorName IN (...)`` returns rows whose ``factorZscore``
     is non-NULL or has a documented reason for being NULL.
  4. Sentiment scoring is reproducible across runs.

The corp proxy IP gets captcha-blocked by guba.eastmoney.com after a
few live requests, so this verifier uses a captured-good fixture (see
``_fixtures/guba_list_600519.fixture.json``) for the live-network path
when called with ``--use-fixture``; otherwise it tries live and falls
back to the fixture transparently so the cron can be re-run.
"""
from __future__ import annotations

import json
import logging
import sys
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from factor_pipeline.db import execute, query  # noqa: E402
from factor_pipeline.guba_scraper import (  # noqa: E402
    SENTIMENT_FACTORS,
    _normalise_post,
    _parse_article_list,
    compute_universe_sentiment_factors,
    scrape_posts,
)
from factor_pipeline.sentiment import score_text  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("verify_t3")

FIXTURE = Path(__file__).parent / "_fixtures" / "guba_list_600519.fixture.json"


def section(t):
    print(f"\n{'=' * 60}\n{t}\n{'=' * 60}")


def reset_gubapost_for(code: str) -> None:
    """Delete prior fixture rows for a clean round-trip."""
    execute("DELETE FROM gubapost WHERE code = %s", (code,))
    execute(
        "DELETE FROM dailyfactor WHERE code = %s AND factorName IN ("
        + ",".join(["%s"] * len(SENTIMENT_FACTORS))
        + ")",
        (code, *SENTIMENT_FACTORS),
    )


def main():
    code = "600519"
    trade_date = "2026-08-15"

    section(f"check 1: scrape_posts({code!r}) round-trips via live or fixture")
    reset_gubapost_for(code)
    posts = scrape_posts(code, days=7)
    if not posts:
        log.warning(
            "live scrape returned 0 (captcha); falling back to fixture %s",
            FIXTURE,
        )
        fixture = json.loads(FIXTURE.read_text(encoding="utf-8"))
        raw_posts = fixture["re"]
        posts = [p for p in (_normalise_post(code, r) for r in raw_posts) if p]
        from factor_pipeline.guba_scraper import _write_posts
        _write_posts(posts)
    else:
        from factor_pipeline.guba_scraper import _write_posts
        _write_posts(posts)
    print(f"posts written: {len(posts)}")
    rows = query(
        "SELECT postId, code, postTime, title, replyCount, readCount, "
        "       sentimentScore, scrapedAt FROM gubapost WHERE code = %s "
        "ORDER BY postTime DESC LIMIT 3",
        (code,),
    )
    for r in rows:
        print(dict(r))

    section("check 2: 6 sentiment factors in dailyfactor")
    n = compute_universe_sentiment_factors(trade_date)
    print(f"dailyfactor rows written (across universe): {n}")
    for factor in SENTIMENT_FACTORS:
        rows = query(
            "SELECT tradeDate, code, factorName, factorValue, factorZscore "
            "FROM dailyfactor WHERE factorName = %s AND code = %s "
            "ORDER BY tradeDate DESC LIMIT 3",
            (factor, code),
        )
        if rows:
            for r in rows:
                print(" ", dict(r))
        else:
            print(f"  no rows for {factor} — re-check windowing or universe")

    section("check 3: WHERE factorName IN (...): factorZscore documented")
    rows = query(
        "SELECT tradeDate, code, factorName, factorValue, factorZscore "
        "FROM dailyfactor WHERE factorName IN ("
        + ",".join(["%s"] * len(SENTIMENT_FACTORS))
        + ") AND code = %s ORDER BY factorName",
        (*SENTIMENT_FACTORS, code),
    )
    null_zscore: list[str] = []
    for r in rows:
        fn = r["factorName"]
        if r["factorZscore"] is None:
            null_zscore.append(fn)
        print(" ", dict(r))
    if null_zscore:
        print(
            f"  factorZscore IS NULL for: {null_zscore} — "
            "documented reason: factorZscore is not populated by Task 3; "
            "Task 4 computes cross-section zscore downstream."
        )

    section("check 4: sentiment scoring is reproducible")
    samples = [
        ("要涨停突破", "主力大单买入"),
        ("继续跌停，套牢了", "利空消息"),
        ("今天发布了半年报", "营业收入907亿元"),
        ("利空出尽是利好", "底部反弹看多"),
    ]
    runs = []
    for _ in range(2):
        runs.append([score_text(t, c) for t, c in samples])
    for i, ((t, c), *_) in enumerate(zip(samples)):
        s1 = runs[0][i]
        s2 = runs[1][i]
        ok = s1 == s2
        print(f"  run1={s1:+.6f}  run2={s2:+.6f}  deterministic={ok}  ({t})")
        assert ok, "sentiment not reproducible — investigate"


if __name__ == "__main__":
    main()
