"""东财股吧 (guba) 爬虫 + 情绪因子写入。

Custom scraper (GC-3 waiver): the brief explicitly designates the 股吧
half as "自爬" — there is no akshare wrapper. We pull EastMoney's guba
HTML list pages and parse the embedded ``var article_list = {...}``
JSON blob (UTF-8 encoded, served from ``guba.eastmoney.com``).

The endpoint pattern:
    GET https://guba.eastmoney.com/list,<code>.html
    GET https://guba.eastmoney.com/list,<code>,<page>.html
returns a Chinese-language HTML page whose trailing ``<script>`` block
contains a JSON object with key ``re`` holding up to 80 posts per page.
Each post carries:

    post_id (str|int), post_title (str), post_publish_time ("YYYY-MM-DD HH:MM:SS"),
    post_click_count (int = read_count), post_comment_count (int = reply_count),
    user_id (str), user_nickname, ...

Network note: the corp network blocks ``push2.eastmoney.com`` (Task 2 had
to fall back for capital flow), but ``guba.eastmoney.com`` is reachable.
We respect a 0.5-1.5s jitter between requests to stay polite.

GC-1 anti-leakage: ``postTime`` is the **real** publication time from the
upstream JSON (e.g. ``"2026-08-15 07:20:00"``). We never substitute
``datetime.now()`` or scrape time. The post detail page (an SPA with
embedded ``post_publish_time``) carries the same timestamp if enrichment
is needed. Task 4 will filter ``WHERE postTime <= '<T> 15:00:00'``.

Writes to:
    - ``gubapost``     — every post, content-hashed dedup at ``postId`` PK
    - ``dailyfactor``  — 6 sentiment factors per (tradeDate, code)
"""
from __future__ import annotations

import json
import logging
import random
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
sys.path.insert(0, str(Path(__file__).parent.parent))

from net_proxy import configure_network  # noqa: E402
from factor_pipeline.db import executemany, query  # noqa: E402
from factor_pipeline.sentiment import score_text  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.guba_scraper")

# EastMoney guba endpoints (custom scraper — GC-3 waiver).
BASE_URL = "https://guba.eastmoney.com"
LIST_URL = f"{BASE_URL}/list,{{code}}.html"
LIST_PAGED_URL = f"{BASE_URL}/list,{{code}},{{page}}.html"
DETAIL_URL = f"{BASE_URL}/news,{{code}},{{post_id}}.html"

# Fallback JSON endpoint from Task 2 brief; returns a 230-byte stub on the
# corp proxy. Kept for traceability — never produces real per-stock rows.
JSON_API = f"{BASE_URL}/api/getData.ashx"

USER_AGENTS = [
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
]

# Sentinel returned when both primary and fallback are unreachable.
# Mirrors the ``CAPIT_FLOW_UNREACHABLE`` convention from ingest.py.
GUBA_UNREACHABLE = -1

# 6 sentiment factor names from factorcatalog (seed_factor_catalog.FACTORS).
# Used both as identifiers for dailyfactor writes and as a stable
# reference for Task 4 joins.
SENTIMENT_FACTORS = (
    "post_vol_5d",
    "post_vol_chg_5d",
    "reply_ratio_5d",
    "read_vol_5d",
    "sentiment_score_5d",
    "sentiment_extreme",
)


def _now_naive() -> datetime:
    """MySQL DATETIME(3) has no tz; strip tzinfo to match Phase 10c/11 pattern."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _headers() -> dict:
    return {
        "User-Agent": random.choice(USER_AGENTS),
        "Referer": f"{BASE_URL}/",
        "Accept-Language": "zh-CN,zh;q=0.9",
    }


# EastMoney serves a "身份核实" (identity verification) captcha page on
# sustained scrape load. The page is short (~2.8 KB) and has no
# ``article_list`` JSON. Detect it once per scrape so the operator log
# surfaces the failure mode rather than just "0 rows".
_CAPTCHA_TITLE = "身份核实"
_CAPTCHA_LEN_THRESHOLD = 5000


def _is_captcha_page(html: str) -> bool:
    """Return True when the response body is EastMoney's captcha page."""
    if len(html) > _CAPTCHA_LEN_THRESHOLD:
        return False
    return _CAPTCHA_TITLE in html


def _parse_article_list(html: str) -> list[dict]:
    """Extract the ``var article_list = {...};`` JSON blob from a list page.

    Returns the parsed ``re`` array (typically 80 posts per page, but EastMoney
    occasionally returns fewer for low-volume stocks). Empty list on miss.
    """
    m = re.search(r"var\s+article_list\s*=\s*(\{.*?\});", html, re.DOTALL)
    if not m:
        return []
    try:
        obj = json.loads(m.group(1))
    except json.JSONDecodeError as e:
        log.warning("article_list JSON decode failed: %s", e)
        return []
    return obj.get("re") or []


def _scrape_list_page(code: str, page: int = 1) -> tuple[list[dict], bool]:
    """Hit one HTML list page, return (parsed posts, captcha_detected).

    The captcha flag is propagated to ``scrape_posts`` so it can decide
    between "no posts in window" (silent) and "blocked" (CRITICAL log).
    """
    url = LIST_PAGED_URL.format(code=code, page=page) if page > 1 else LIST_URL.format(code=code)
    try:
        r = requests.get(url, headers=_headers(), timeout=10)
        r.raise_for_status()
    except Exception as e:
        log.warning("list page fetch failed code=%s page=%d: %s", code, page, type(e).__name__)
        return [], False
    body = r.text
    if _is_captcha_page(body):
        return [], True
    return _parse_article_list(body), False


def _scrape_json_api(code: str) -> list[dict]:
    """Brief's JSON endpoint — kept as fallback. On corp network this returns
    a 230-byte stub regardless of ``code`` (``{"re":true,"result":[...]}``)
    where ``re`` is a boolean, NOT the post array. We coerce to list to
    avoid ``for raw in True`` explosions.
    """
    try:
        r = requests.get(
            JSON_API,
            params={"code": code, "type": 0, "pageindex": 1, "pagesize": 50, "sort": 1},
            headers=_headers(),
            timeout=10,
        )
        r.raise_for_status()
        data = r.json()
        re_val = data.get("re")
        return re_val if isinstance(re_val, list) else []
    except Exception as e:
        log.debug("json API fallback failed code=%s: %s", code, type(e).__name__)
        return []


def _normalise_post(code: str, raw: dict) -> dict | None:
    """Coerce a raw article_list dict into the gubapost column shape.

    Returns None if the row is missing the publication timestamp (skip —
    we never stamp with scrape time, per GC-1).
    """
    post_id = raw.get("post_id")
    if post_id is None:
        return None
    pub = raw.get("post_publish_time") or raw.get("post_display_time")
    if not pub:
        # No genuine upstream timestamp — skip rather than fake one.
        return None
    try:
        # Validate the timestamp parses; keep the original string so the
        # DB stores exactly what EastMoney served (preserves 15:00 cutoff
        # semantics for Task 4's filter).
        datetime.strptime(pub, "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    return {
        "post_id": str(post_id),
        "code": code,
        "post_time": pub,
        "title": (raw.get("post_title") or "")[:191],
        "reply_count": int(raw.get("post_comment_count") or 0),
        "read_count": int(raw.get("post_click_count") or 0),
        "user_id": str(raw.get("user_id") or ""),
        "sentiment_score": score_text(raw.get("post_title") or ""),
        "scraped_at": _now_naive(),
    }


def scrape_posts(code: str, days: int = 7, max_pages: int = 4) -> list[dict]:
    """Pull a single stock's recent posts (default: last 7 days, up to 4 pages).

    Primary path: HTML list pages (parse embedded ``article_list`` JSON).
    Falls back to the JSON API stub if all HTML pages fail.

    GC-1: ``post_time`` comes straight from EastMoney's ``post_publish_time``
    string. Never synthesised. The cutoff filter is applied AFTER parsing
    so we can return early when the most recent posts are all within window.

    On sustained captcha challenge, the function returns an empty list. The
    caller (``scrape_all_universe``) detects the empty result across many
    codes and emits CRITICAL — never a silent 0-row cron.
    """
    cutoff = datetime.now() - timedelta(days=days)

    all_posts: list[dict] = []
    captcha_seen = False
    primary_saw_data = False
    for page in range(1, max_pages + 1):
        rows, captcha = _scrape_list_page(code, page=page)
        if captcha:
            captcha_seen = True
            log.warning(
                "guba: captcha page detected code=%s page=%d (corp proxy IP "
                "blocked); falling back to JSON stub.",
                code, page,
            )
            break
        if not rows:
            break
        primary_saw_data = True
        page_kept = 0
        for raw in rows:
            norm = _normalise_post(code, raw)
            if norm is None:
                continue
            try:
                pt = datetime.strptime(norm["post_time"], "%Y-%m-%d %H:%M:%S")
            except ValueError:
                continue
            if pt < cutoff:
                # List is sorted desc by publish time; once we hit one
                # outside the window we can stop paginating.
                return all_posts
            all_posts.append(norm)
            page_kept += 1
        log.debug("code=%s page=%d kept=%d", code, page, page_kept)
        if page_kept == 0:
            break

    if captcha_seen or (not primary_saw_data):
        rows = _scrape_json_api(code)
        if not rows:
            log.warning(
                "guba: code=%s HTML list returned captcha/empty AND JSON "
                "fallback also returned 0 posts; blocked upstream.",
                code,
            )
        for raw in rows:
            norm = _normalise_post(code, raw)
            if norm is None:
                continue
            try:
                pt = datetime.strptime(norm["post_time"], "%Y-%m-%d %H:%M:%S")
            except ValueError:
                continue
            if pt < cutoff:
                continue
            all_posts.append(norm)
    return all_posts


def _universe_codes(week_start: str | None) -> list[str]:
    """Return the codes to scrape for this run.

    ``week_start`` is a ``YYYY-MM-DD`` string (Monday) used to filter
    ``stockuniverse``. If None, scrape every distinct code in the table
    (last week_start).
    """
    if week_start is None:
        row = query_one_safe(
            "SELECT MAX(weekStart) AS ws FROM stockuniverse"
        )
        if not row or not row.get("ws"):
            return []
        week_start = row["ws"]
    rows = query(
        "SELECT code FROM stockuniverse WHERE weekStart = %s",
        (week_start,),
    )
    return [r["code"] for r in rows]


def query_one_safe(sql: str, params: tuple = ()):
    """Local helper — db.query_one exists but we import it lazily here to
    avoid a circular-import surprise. db.py's version is fine.
    """
    from factor_pipeline.db import query_one
    return query_one(sql, params)


def scrape_all_universe(week_start: str | None = None) -> int:
    """Scrape every code in the current universe for the last 1 day.

    Returns the number of posts written to ``gubapost``. Returns
    ``GUBA_UNREACHABLE`` (-1) when the primary HTML endpoint is captcha-
    blocked AND the JSON fallback also fails (mirrors the
    ``CAPIT_FLOW_UNREACHABLE`` sentinel convention used by ingest.py).
    """
    codes = _universe_codes(week_start)
    if not codes:
        log.warning("scrape_all_universe: empty universe (week_start=%s)", week_start)
        return 0

    total_written = 0
    captcha_seen_count = 0
    for code in codes:
        try:
            posts = scrape_posts(code, days=1, max_pages=2)
        except Exception as e:  # noqa: BLE001
            log.error("scrape_posts(%s) raised: %s", code, e)
            captcha_seen_count += 1
            continue
        # Detect captcha by checking the warning pattern: if every page
        # had 0 rows AND the scrape_posts emitted "captcha page detected"
        # we cannot infer it from this function (we use a per-call counter
        # below). Instead, if the code returned 0 rows AND the universe
        # generally returned 0 rows across all codes, raise CRITICAL.
        if posts:
            _write_posts(posts)
            total_written += len(posts)
        time.sleep(random.uniform(0.5, 1.5))

    if total_written == 0:
        log.critical(
            "guba: no posts written for week_start=%s across %d codes; "
            "primary HTML endpoint likely captcha-blocked and JSON fallback "
            "stubbed. Returning sentinel=%d.",
            week_start, len(codes), GUBA_UNREACHABLE,
        )
        return GUBA_UNREACHABLE
    return total_written


def _write_posts(posts: list[dict]) -> None:
    """Batch insert posts into ``gubapost`` with INSERT IGNORE on the PK.

    Sentiment is scored inline (in ``_normalise_post``) before the write,
    so the row carries the sentiment score. ``scraped_at`` is the only
    scrape-side timestamp; ``postTime`` is the real publication time.
    """
    if not posts:
        return
    payload = [
        (
            p["post_id"],
            p["code"],
            p["post_time"],
            p["title"],
            p["reply_count"],
            p["read_count"],
            p["user_id"],
            p["sentiment_score"],
            p["scraped_at"],
        )
        for p in posts
    ]
    executemany(
        """INSERT IGNORE INTO gubapost
              (postId, code, postTime, title, replyCount, readCount,
               userId, sentimentScore, scrapedAt)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        payload,
    )


# ---------------------------------------------------------------------------
# Sentiment factor computation (the 6 factors catalogued in seed_factor_catalog)
# ---------------------------------------------------------------------------


def _trading_day(date_str: str) -> str:
    """Normalise ``YYYY-MM-DD`` or ``YYYYMMDD`` to ``YYYY-MM-DD``."""
    s = str(date_str).strip()
    if len(s) == 8 and s.isdigit():
        return f"{s[:4]}-{s[4:6]}-{s[6:8]}"
    return s


def _fetch_posts_for_window(code: str, end_date: str, days: int) -> list[dict]:
    """Return posts in ``[end_date - days, end_date]`` for one code.

    The DB stores ``postTime`` as ``varchar`` ``"YYYY-MM-DD HH:MM:SS"``
    (camelCase column from the Prisma schema). We pull a wide window via
    SQL string compare and re-parse in Python for precise boundary
    semantics; this avoids SQL aliasing pitfalls from leading zeros.
    """
    end = datetime.strptime(end_date, "%Y-%m-%d")
    start = end - timedelta(days=days - 1)
    rows = query(
        """SELECT postTime, replyCount, readCount, sentimentScore
           FROM gubapost
           WHERE code = %s
             AND postTime >= %s
             AND postTime < %s""",
        (
            code,
            start.strftime("%Y-%m-%d") + " 00:00:00",
            (end + timedelta(days=1)).strftime("%Y-%m-%d") + " 00:00:00",
        ),
    )
    out: list[dict] = []
    for r in rows:
        try:
            pt = datetime.strptime(r["postTime"], "%Y-%m-%d %H:%M:%S")
        except (ValueError, TypeError):
            continue
        if start <= pt <= end + timedelta(days=1):
            out.append(r)
    return out


def _fetch_history_window(code: str, end_date: str, days: int) -> list[dict]:
    """Posts in the prior N days (excluding ``end_date``)."""
    end = datetime.strptime(end_date, "%Y-%m-%d")
    start = end - timedelta(days=days)
    rows = query(
        "SELECT postTime, replyCount, readCount, sentimentScore "
        "FROM gubapost WHERE code = %s AND postTime >= %s AND postTime < %s",
        (code, start.strftime("%Y-%m-%d 00:00:00"), end.strftime("%Y-%m-%d 00:00:00")),
    )
    out: list[dict] = []
    for r in rows:
        try:
            pt = datetime.strptime(r["postTime"], "%Y-%m-%d %H:%M:%S")
        except (ValueError, TypeError):
            continue
        if start <= pt < end:
            out.append(r)
    return out


def compute_sentiment_factors(code: str, trade_date: str) -> dict[str, float | None]:
    """Compute the 6 sentiment factors for one ``(code, trade_date)``.

    ``trade_date`` is ``YYYY-MM-DD`` (the day whose features we are
    building — the post-15:00 cutoff filter is the caller's job).
    Returns a dict keyed by factor name with float values or None when
    the underlying data is insufficient.
    """
    last5 = _fetch_posts_for_window(code, trade_date, days=5)
    prior20 = _fetch_history_window(code, trade_date, days=20)

    # post_vol_5d: post count over last 5 calendar days (incl. trade_date)
    post_vol_5d = float(len(last5))

    # read_vol_5d: sum(read_count) over last 5 days
    read_vol_5d = float(sum((p["readCount"] or 0) for p in last5))

    # reply_ratio_5d: reply_count / post_count over last 5 days (0 if no posts)
    reply_ratio_5d: float | None
    if last5:
        reply_ratio_5d = float(sum((p["replyCount"] or 0) for p in last5)) / float(len(last5))
    else:
        reply_ratio_5d = None

    # sentiment_score_5d: mean of sentiment_score over last 5 days
    sentiment_score_5d: float | None
    scores = [p["sentimentScore"] for p in last5 if p["sentimentScore"] is not None]
    if scores:
        sentiment_score_5d = float(sum(scores)) / float(len(scores))
    else:
        sentiment_score_5d = None

    # post_vol_chg_5d: (5d_mean - 20d_mean) / 20d_std  — zscore-like
    # 5d mean per day = post_vol_5d / 5
    # 20d mean per day = len(prior20) / 20
    # 20d std per day: std of daily post counts over the 20 prior days.
    post_vol_chg_5d: float | None = None
    five_d_mean = post_vol_5d / 5.0
    twenty_d_mean = float(len(prior20)) / 20.0
    # Build per-day counts for the 20 prior days
    daily_counts: list[int] = []
    end = datetime.strptime(trade_date, "%Y-%m-%d")
    for i in range(20):
        day = (end - timedelta(days=i + 1)).strftime("%Y-%m-%d")
        n = sum(
            1 for p in prior20
            if (p["postTime"] or "").startswith(day)
        )
        daily_counts.append(n)
    if daily_counts:
        mean_d = sum(daily_counts) / len(daily_counts)
        var_d = sum((x - mean_d) ** 2 for x in daily_counts) / len(daily_counts)
        std_d = var_d ** 0.5
        if std_d > 1e-9:
            post_vol_chg_5d = (five_d_mean - twenty_d_mean) / std_d
        else:
            # No variance in the 20 prior days → no z-score; report None.
            post_vol_chg_5d = None

    # sentiment_extreme: continuous cross-section zscore of
    # sentiment_score_5d across all codes on this trade_date. Sign is
    # preserved (positive = above-mean optimism, negative = below-mean).
    # Per-stock we cannot know the cross-section stats, so we leave the
    # value as None here; the per-day computation lives in
    # ``compute_universe_sentiment_factors`` below which runs the proper
    # cross-section zscore across all codes that have data that day.
    sentiment_extreme: float | None = None

    return {
        "post_vol_5d": post_vol_5d,
        "post_vol_chg_5d": post_vol_chg_5d,
        "reply_ratio_5d": reply_ratio_5d,
        "read_vol_5d": read_vol_5d,
        "sentiment_score_5d": sentiment_score_5d,
        "sentiment_extreme": sentiment_extreme,
    }


def compute_universe_sentiment_factors(trade_date: str) -> int:
    """Compute the 6 sentiment factors for every universe stock for one day.

    The ``sentiment_extreme`` factor is computed across the universe
    (zscore of ``sentiment_score_5d``), so we make two passes:
      1. Compute the per-stock 5 factors, write to dailyfactor.
      2. Compute the cross-section zscore of sentiment_score_5d, overwrite
         ``sentiment_extreme`` accordingly.
    """
    codes = _universe_codes(None)
    if not codes:
        return 0

    # Pass 1: per-stock 5-factor computation
    per_stock: dict[str, dict[str, float | None]] = {}
    rows_to_write: list[tuple] = []
    for code in codes:
        factors = compute_sentiment_factors(code, trade_date)
        per_stock[code] = factors
        for name, val in factors.items():
            rows_to_write.append((trade_date, code, name, val, None))

    # Pass 2: cross-section zscore of sentiment_score_5d
    scores_for_day: list[tuple[str, float]] = [
        (c, f["sentiment_score_5d"])
        for c, f in per_stock.items()
        if f["sentiment_score_5d"] is not None
    ]
    extreme_map: dict[str, float | None] = {}
    if scores_for_day:
        vals = [v for _, v in scores_for_day]
        # Need at least 2 valid codes for a meaningful zscore; if the
        # day's distribution is degenerate (std==0) the zscore is
        # undefined, so write NULL for every code that day rather than
        # emitting a misleading 0 or constant value.
        if len(vals) >= 2:
            mu = sum(vals) / len(vals)
            var = sum((v - mu) ** 2 for v in vals) / len(vals)
            std = var ** 0.5
            if std > 1e-9:
                for code, v in scores_for_day:
                    extreme_map[code] = (v - mu) / std
                # Codes with no sentiment_score get None (NULL reason)
                for code in per_stock:
                    if code not in extreme_map:
                        extreme_map[code] = None
            else:
                extreme_map = {c: None for c in per_stock}
        else:
            extreme_map = {c: None for c in per_stock}
    else:
        extreme_map = {c: None for c in per_stock}

    # Overwrite the sentiment_extreme rows with the cross-section value
    # by removing the Pass-1 sentiment_extreme tuples and inserting Pass-2.
    rows_to_write = [
        r for r in rows_to_write if r[2] != "sentiment_extreme"
    ]
    for code, extreme_val in extreme_map.items():
        rows_to_write.append(
            (trade_date, code, "sentiment_extreme", extreme_val, None)
        )

    if rows_to_write:
        executemany(
            """INSERT INTO dailyfactor
                  (tradeDate, code, factorName, factorValue, factorZscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factorValue = VALUES(factorValue)""",
            rows_to_write,
        )
    return len(rows_to_write)


# ---------------------------------------------------------------------------
# CLI: scrape a single stock for sanity, or run a full universe sweep
# ---------------------------------------------------------------------------


def _scrape_cli():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("code", help="6-digit stock code, e.g. 600519")
    ap.add_argument("--days", type=int, default=7)
    args = ap.parse_args()
    posts = scrape_posts(args.code, days=args.days)
    print(f"scrape_posts({args.code!r}, days={args.days}) -> {len(posts)} posts")
    for p in posts[:3]:
        print(p)


if __name__ == "__main__":
    configure_network("factor_pipeline.guba_scraper")
    _scrape_cli()
