"""akshare 数据接入主入口。

Each function is independently callable, returns ``int`` (rows written),
and never raises — failures are logged and return 0 so a single dead
endpoint can't break the pipeline. A retry/backoff wraps every akshare
call because the corporate proxy occasionally drops connections to
specific eastmoney subdomains.

Writes only to Prisma-managed tables (Task 1 + Phase 11 init created the
schema; Task 2 review added the ``DailyFactor`` table for raw factor
storage with camelCase columns and the 3-tuple PK the spec mandates).

GC-1: every row's ``tradeDate`` equals the input ``date`` arg, never
auto-filled with today's date. Date-only upstream sources (announcements)
are attributed to the *next* trading day and the separate ``timeImputed``
boolean on ``Announcement`` flags synthesised rows, so downstream
consumers can distinguish imputed rows from per-row-timestamped rows
without overloading the ``summary`` column.
"""
from __future__ import annotations

import hashlib
import logging
import re
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import akshare as ak
import pandas as pd

_REPO_ROOT = Path(__file__).resolve().parent.parent.parent
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))
sys.path.insert(0, str(Path(__file__).parent.parent))

from net_proxy import configure_network  # noqa: E402
from factor_pipeline.announcement_classifier import classify  # noqa: E402
from factor_pipeline.db import execute, executemany, query  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.ingest")


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------


def _today_str() -> str:
    return datetime.now().strftime("%Y%m%d")


def _now_naive() -> datetime:
    """MySQL DATETIME(3) has no tz; strip tzinfo to match Phase 10c pattern."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def _retry(fn, *args, retries: int = 3, sleep: float = 2.0, **kwargs):
    """Call ``fn`` with retries; log and return ``None`` if all attempts fail."""
    last: Exception | None = None
    for attempt in range(retries):
        try:
            return fn(*args, **kwargs)
        except Exception as e:  # noqa: BLE001 - we want to log everything
            last = e
            log.warning(
                "%s failed (attempt %d/%d): %s",
                getattr(fn, "__name__", str(fn)),
                attempt + 1,
                retries,
                type(e).__name__,
            )
            if attempt < retries - 1:
                time.sleep(sleep * (attempt + 1))
    log.error("%s permanently failed: %s", fn, last)
    return None


def _safe_str(v) -> str:
    if v is None or (isinstance(v, float) and pd.isna(v)):
        return ""
    return str(v).strip()


def _safe_float(v) -> float | None:
    if v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if pd.isna(x):
        return None
    return x


# ---------------------------------------------------------------------------
# trade-calendar cache for next-trading-day resolution (announcements T+1)
# ---------------------------------------------------------------------------

_TRADING_DAYS: list[str] | None = None  # sorted list of YYYYMMDD strings


def _load_trading_days() -> list[str]:
    global _TRADING_DAYS
    if _TRADING_DAYS is not None:
        return _TRADING_DAYS
    df = _retry(ak.tool_trade_date_hist_sina)
    if df is None or df.empty:
        # Fallback: weekday-only calendar (skips weekends, ignores holidays).
        # Never silently produce the wrong date for unknown days.
        log.warning(
            "trade calendar unavailable; falling back to weekday-only resolution"
        )
        days: list[str] = []
        cur = datetime(2024, 1, 1)
        end = datetime(2027, 12, 31)
        while cur <= end:
            if cur.weekday() < 5:
                days.append(cur.strftime("%Y%m%d"))
            cur += timedelta(days=1)
        _TRADING_DAYS = days
        return _TRADING_DAYS
    _TRADING_DAYS = [
        d.strftime("%Y%m%d") for d in pd.to_datetime(df.iloc[:, 0]).dt.date
    ]
    return _TRADING_DAYS


def _next_trading_day(date_str: str) -> str | None:
    """Return the next trading day strictly after ``date_str`` (YYYYMMDD)."""
    days = _load_trading_days()
    for d in days:
        if d > date_str:
            return d
    return None


# ---------------------------------------------------------------------------
# ingest_lhb — stock_lhb_detail_em (datacenter-web) → RegulatoryEvent
# ---------------------------------------------------------------------------


def ingest_lhb(date: str) -> int:
    """龙虎榜:行级上榜明细写入 ``RegulatoryEvent(event_type='lhb')``.

    akshare: ``stock_lhb_detail_em(start_date, end_date)`` (eastmoney datacenter).
    date 格式 ``YYYYMMDD``。
    """
    df = _retry(ak.stock_lhb_detail_em, start_date=date, end_date=date)
    if df is None or df.empty:
        return 0

    rows = []
    for _, r in df.iterrows():
        code = _safe_str(r.get("代码"))
        if not code:
            continue
        rows.append(
            (
                f"lhb_{date}_{code}",
                code,
                "lhb",
                date,
                _safe_str(r.get("上榜原因")),
                "akshare:stock_lhb_detail_em",
                _now_naive(),
            )
        )
    if rows:
        # INSERT IGNORE is the MySQL analogue of the brief's INSERT OR IGNORE.
        executemany(
            """INSERT IGNORE INTO regulatoryevent
                  (eventId, code, eventType, eventDate, description, source, createdAt)
               VALUES (%s, %s, %s, %s, %s, %s, %s)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_margin — stock_margin_szse + stock_margin_sse → dailyfactor
# ---------------------------------------------------------------------------


# Stable ASCII factor names mapped to the (Chinese-source) eastmoney columns.
# These line up with the seed entries in factorcatalog where applicable and
# otherwise use the same prefix convention as the column header (suffix _sh/_sz
# marks the market). Task 4 will join on factorName = these values.
MARGIN_FACTOR_MAP = {
    "融资余额": "margin_balance",
    "融券余量": "margin_short_volume",
    "融券余额": "margin_short_balance",
    "融券卖出额": "margin_short_sell",
    "融资融券余额": "margin_total_balance",
    "融资买入额": "margin_buy",
}


def _margin_rows(df, market: str) -> list[tuple]:
    """Map an eastmoney 融资融券 DataFrame to ``(value, factor_name)`` tuples.

    Eastmoney returns market-level aggregate totals; we capture the SH / SZ
    totals into ``dailyfactor`` keyed by ``code = market``.

    On Windows the akshare-returned columns come back GBK-encoded; this
    function tolerates either encoding by trying both spellings.
    """
    if df is None or df.empty:
        return []
    r = df.iloc[0]
    candidates = {
        "融资余额": ["融资余额", "rzye", "RZE"],
        "融券余量": ["融券余量", "rqyl", "RQYL"],
        "融券余额": ["融券余额", "rqye", "RQYE", "融券余量金额"],
        "融券卖出额": ["融券卖出额", "融券卖出量"],
        "融资融券余额": ["融资融券余额", "rzrqye", "RZRQYE"],
        "融资买入额": ["融资买入额", "rzmr"],
    }
    parsed: dict[str, float | None] = {}
    for out, keys in candidates.items():
        val = None
        for k in keys:
            if k in df.columns:
                val = _safe_float(r.get(k))
                if val is not None:
                    break
        parsed[out] = val

    out_rows = []
    for col_name, val in parsed.items():
        if val is None:
            continue
        # Stable ASCII factor_name (Task 4 joins on these literals).
        factor = MARGIN_FACTOR_MAP.get(col_name, f"margin_{col_name}")
        out_rows.append((val, f"{factor}_{market}"))
    return out_rows


def ingest_margin(date: str) -> int:
    """两融余额(日级市场合计)。akshare: stock_margin_szse + stock_margin_sse."""
    rows: list[tuple] = []

    sz = _retry(ak.stock_margin_szse, date=date)
    # SSE margin takes a date RANGE (start_date/end_date), not a single date.
    sh = _retry(ak.stock_margin_sse, start_date=date, end_date=date)
    for df, mkt in [(sz, "sz"), (sh, "sh")]:
        for val, factor_label in _margin_rows(df, mkt):
            rows.append((date, mkt, factor_label, val, None))

    if rows:
        # On conflict, update value (idempotent re-run).
        executemany(
            """INSERT INTO dailyfactor
                  (tradeDate, code, factorName, factorValue, factorZscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factorValue = VALUES(factorValue)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_sector — stock_board_industry_name_ths → dailyfactor
# ---------------------------------------------------------------------------


_SECTOR_NAME_CACHE: dict[str, str] | None = None


def _sector_name_map() -> dict[str, str]:
    """Return {code: name} of THS industry boards (90 rows)."""
    global _SECTOR_NAME_CACHE
    if _SECTOR_NAME_CACHE is not None:
        return _SECTOR_NAME_CACHE
    df = _retry(ak.stock_board_industry_name_ths)
    if df is None or df.empty:
        _SECTOR_NAME_CACHE = {}
        return _SECTOR_NAME_CACHE
    name_col = "name" if "name" in df.columns else df.columns[0]
    code_col = "code" if "code" in df.columns else df.columns[1]
    _SECTOR_NAME_CACHE = dict(zip(df[code_col].astype(str), df[name_col].astype(str)))
    return _SECTOR_NAME_CACHE


def _sector_spot_pct(symbol: str) -> float | None:
    """Per-sector latest pct change via THS endpoint.

    THS spot endpoint is reliable from datacenter-style hosts (no push2).
    ``symbol`` is the THS sector **name** (e.g. '元件'), not the numeric
    code returned by ``stock_board_industry_name_ths``.
    """
    df = _retry(ak.stock_board_industry_index_ths, symbol=symbol, start_date="20240101", end_date="20990101")
    if df is None or df.empty:
        return None
    for col in ("涨跌幅", "pct_change", "change_pct"):
        if col in df.columns:
            v = _safe_float(df.iloc[-1].get(col))
            if v is not None:
                return v
    return None


def ingest_sector(date: str) -> int:
    """板块行业名称 → ``dailyfactor`` per sector code (one row per sector).

    Per-sector spot pct is **not** written here: it requires 90 sequential
    HTTP calls and is far slower than computing pct from constituents on the
    client side in Task 4. The 90-row ``sector_name`` sentinel provides the
    (date, code) spine for downstream joining.
    """
    name_map = _sector_name_map()
    if not name_map:
        return 0

    rows = [
        (date, code, "sector_name", 1.0, None) for code in name_map
    ]
    if rows:
        executemany(
            """INSERT INTO dailyfactor
                  (tradeDate, code, factorName, factorValue, factorZscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factorValue = VALUES(factorValue)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_capital_flow — eastmoney individual fund flow rank
# ---------------------------------------------------------------------------


# Sentinel returned by ingest_capital_flow when the upstream is unreachable.
# Callers must distinguish this from a legitimate zero — a "legitimate zero"
# of a fund-flow rank endpoint is impossible (full-market ranks always
# return ~tens of rows on a working day).
CAPIT_FLOW_UNREACHABLE = -1


def ingest_capital_flow(date: str) -> int:
    """主力资金 rank snapshot(全市场)→ ``dailyfactor`` per code.

    akshare: ``stock_individual_fund_flow_rank(indicator='今日')``. This
    endpoint is hosted on ``push2.eastmoney.com`` and is frequently
    unreachable through the corporate proxy. When the call fails, we
    return ``CAPIT_FLOW_UNREACHABLE`` (``-1``) — a sentinel distinct from
    a legitimate 0 — and log at CRITICAL severity. Downstream cron must
    treat -1 as an alarm condition (zero rows written for a full-market
    rank endpoint is not plausible on a working day).

    Returns:
        int — rows written on success; ``CAPIT_FLOW_UNREACHABLE`` if
        upstream is unreachable and no rows were written.
    """
    df = _retry(ak.stock_individual_fund_flow_rank, indicator="今日")
    if df is None or df.empty:
        log.critical(
            "capital_flow UNREACHABLE on date=%s — push2.eastmoney.com "
            "returned 0 rows; no factor rows written (sentinel=%d).",
            date,
            CAPIT_FLOW_UNREACHABLE,
        )
        return CAPIT_FLOW_UNREACHABLE

    rows = []
    # Eastmoney occasionally renames these columns across versions.
    code_keys = ["代码", "股票代码", "f12"]
    main_keys = ["主力净流入-净额", "主力净额", "f62"]
    for _, r in df.iterrows():
        code = ""
        for k in code_keys:
            if k in df.columns:
                code = _safe_str(r.get(k))
                if code:
                    break
        if not code:
            continue

        val = None
        for k in main_keys:
            if k in df.columns:
                val = _safe_float(r.get(k))
                if val is not None:
                    break
        rows.append((date, code, "main_capital_flow_raw", val, None))
    if rows:
        executemany(
            """INSERT INTO dailyfactor
                  (tradeDate, code, factorName, factorValue, factorZscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factorValue = VALUES(factorValue)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_us_futures — futures_foreign_hist (DATED history) → dailyfactor
# ---------------------------------------------------------------------------


# Symbol set on ``futures_foreign_hist``: returns dated daily history per
# contract. We keep the 5 contracts most relevant to "US session" factors.
# These are the symbols recognised by ``futures_foreign_commodity_subscribe_exchange_symbol``.
_US_FUTURES_SYMBOL_KEEP = {
    "ES",  # E-mini S&P 500
    "NQ",  # E-mini Nasdaq-100
    "YM",  # E-mini Dow
    "CL",  # WTI crude
    "GC",  # Gold
}


def ingest_us_futures(date: str) -> int:
    """美股期货隔夜表现(dated history)→ ``dailyfactor`` per symbol.

    The previous implementation called ``futures_global_spot_em()`` which
    returns the **current** snapshot and ignores the ``date`` argument —
    a re-run overwrote the previous day's values with live prices. Review
    Finding 4: switched to ``futures_foreign_hist(symbol=...)`` which
    returns genuinely dated history (e.g. ``CL`` goes back to 1996-08-13).

    Symbol mapping (``futures_global_spot_em`` -> ``futures_foreign_hist``):
        ``ESmain`` -> ``ES``
        ``NQmain`` -> ``NQ``
        ``YMmain`` -> ``YM``
        ``CL00Y``  -> ``CL``
        ``GC00Y``  -> ``GC``
    The downstream ``factorName`` literal stays ``us_futures_overnight_raw``
    so Task 4's join is unaffected; the ``code`` column is the canonical
    sina contract symbol.
    """
    rows: list[tuple] = []
    for symbol in _US_FUTURES_SYMBOL_KEEP:
        df = _retry(ak.futures_foreign_hist, symbol=symbol)
        if df is None or df.empty:
            log.warning("us_futures: empty history for symbol=%s", symbol)
            continue
        # Find the row whose ``date`` column matches the requested YYYYMMDD.
        if "date" not in df.columns:
            log.warning("us_futures: 'date' column missing for %s", symbol)
            continue
        # Normalise both sides to YYYYMMDD for robust matching.
        dates_norm = pd.to_datetime(df["date"]).dt.strftime("%Y%m%d")
        match = df[dates_norm == date]
        if match.empty:
            log.warning(
                "us_futures: no row for symbol=%s date=%s "
                "(history starts %s, ends %s)",
                symbol, date, dates_norm.iloc[0], dates_norm.iloc[-1],
            )
            continue
        row = match.iloc[-1]
        close = _safe_float(row.get("close"))
        # Overnight pct change: (today_close - prev_close) / prev_close.
        prev_close = None
        prev_idx = match.index[0] - 1
        if prev_idx >= 0:
            prev_close = _safe_float(df.iloc[prev_idx].get("close"))
        pct = None
        if close is not None and prev_close not in (None, 0):
            pct = (close - prev_close) / prev_close * 100.0

        if pct is not None:
            rows.append((date, symbol, "us_futures_overnight_raw", pct, None))
        if close is not None:
            rows.append((date, symbol, "us_futures_close_raw", close, None))

    if rows:
        executemany(
            """INSERT INTO dailyfactor
                  (tradeDate, code, factorName, factorValue, factorZscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factorValue = VALUES(factorValue)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_announcements — eastmoney stock_notice_report → Announcement
# ---------------------------------------------------------------------------


_TIME_RE = re.compile(r"(\d{2}):(\d{2})")


def _parse_hhmm(s: str) -> tuple[int, int] | None:
    m = _TIME_RE.search(s)
    if not m:
        return None
    return int(m.group(1)), int(m.group(2))


def ingest_announcements(date: str) -> int:
    """盘后公告→ ``Announcement`` with jieba-classified type.

    akshare: ``stock_notice_report(date=date)`` (eastmoney push2 — flaky via
    corp proxy; on persistent failure, returns 0).

    GC-1 anti-leakage (Review Finding 1, round-2): ``stock_notice_report``
    1.18.83 returns **date-only** granularity — no per-row publication
    time. The ingest layer's job is to record what was published and
    **when** as faithfully as the upstream allows; it is **not** its job
    to drop rows that look risky. Filtering by public-availability is
    Task 4's responsibility (it has the rolling-window context).

    Concretely:

    * **Row carries a genuine intraday timestamp** (e.g. ``09:30``,
      ``15:35``): STORE it with its true ``annTime`` exactly as published.
      The timestamp itself carries the meaning; do not drop it.
    * **Row has no per-row time** (date-only upstream): attribute to the
      **next trading day** (``T+1``) at ``15:30:00`` and set
      ``timeImputed = true``. This is the conservative default: downstream
      consumers can exclude imputed rows in one query, and the row is
      never silently stamped on T (the round-1 leak).
    * **``summary`` column** is reserved for the announcement's actual
      summary text (spec §2.3). It is never overloaded with metadata
      (round-1 wrote ``"date-imputed to <T+1>"`` here, which destroyed
      the column). The ``timeImputed`` boolean carries the flag instead.

    AnnTime / timeImputed format examples:
      - ``annTime="2026-08-12 09:30:00", timeImputed=0``  (genuine upstream time)
      - ``annTime="2026-08-13 15:30:00", timeImputed=1``  (date-only row attributed to T+1)
    """
    df = _retry(ak.stock_notice_report, date=date)
    if df is None or df.empty:
        return 0

    # Pre-clean: remove any rows previously written for this ``date`` by
    # an older ingest run. Old annIds used a row-index suffix; new annIds
    # are content-deterministic, so the two don't dedupe at the PK. The
    # upstream gives us the (date, code, title) tuple as ground truth, and
    # for a given tuple there should be exactly ONE row.
    execute(
        """DELETE FROM announcement
            WHERE annId LIKE %s""",
        (f"em_{date}_%",),
    )

    next_td = _next_trading_day(date)

    rows: list[tuple] = []
    for idx, r in df.iterrows():
        title = _safe_str(r.get("公告标题"))
        code = _safe_str(r.get("代码"))
        if not (code and title):
            continue
        # Deterministic, cross-process stable annId.
        # ``hash(title)`` is randomised per process (PEP 456 / PYTHONHASHSEED)
        # so two separate runs would produce different annIds for the same
        # announcement; INSERT IGNORE would never dedupe and the table
        # couldn't be safely appended to. ``hashlib.sha1`` is stable across
        # processes and Unicode-safe.
        title_hash = hashlib.sha1(title.encode("utf-8")).hexdigest()[:12]
        ann_id = f"em_{date}_{code}_{title_hash}"

        raw_time = _safe_str(r.get("公告时间")) or _safe_str(r.get("公告日期"))
        # Detect genuine row-level time (e.g. "2026-08-12 15:35:00" or
        # "...T15:35:00..."): when a hh:mm pair is present, honour it.
        hhmm = _parse_hhmm(raw_time) if raw_time else None
        if hhmm is not None:
            # Round-1 fix dropped intraday rows (< 15:30) outright. That
            # was inverted: an announcement published at 09:30 on day T
            # WAS public before T's 15:00 close, so it is legitimate input
            # to T's features. The timestamp carries the semantics; let
            # Task 4 filter with `annTime <= '<T> 15:00:00'`.
            ann_time_str = raw_time
            time_imputed = False
        else:
            # No per-row time. Attribute to NEXT trading day (T+1) so the
            # row is information first usable on T+1 — never silently on T.
            if next_td is None:
                log.warning(
                    "announcements: no next trading day after %s; dropping row", date
                )
                continue
            ann_time_str = f"{next_td[:4]}-{next_td[4:6]}-{next_td[6:8]} 15:30:00"
            time_imputed = True

        ann_type, impact = classify(title)
        rows.append(
            (
                ann_id,
                code,
                ann_time_str,
                ann_type,
                title,
                "",  # summary — left empty; reserved for real content
                impact,
                time_imputed,
                _now_naive(),
            )
        )
    if rows:
        executemany(
            """INSERT IGNORE INTO announcement
                  (annId, code, annTime, annType, title, summary,
                   sentimentImpact, timeImputed, createdAt)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_regulatory — cninfo direct POST (GC-3 waiver, see comment)
# ---------------------------------------------------------------------------


def _cninfo_category_query(
    date_str: str, category: str = "category_jgcs_szsh"
) -> list[dict]:
    """Direct cninfo POST, paginated until exhausted.

    The brief's ``stock_circular_an()`` no longer exists in akshare 1.18.83
    — this is a deliberate **GC-3 waiver**: the user's design choice was
    to POST cninfo directly rather than proxy through akshare. The endpoint
    ``http://www.cninfo.com.cn/new/hisAnnouncement/query`` returns
    announcements for the requested category (``category_jgcs_szsh`` =
    监管措施) with per-row epoch-millisecond ``announcementTime``.

    Pagination: the previous implementation hard-coded ``pageSize: 30``
    which silently truncated high-volume regulatory days. We now loop
    pages until ``totalPages`` is exhausted, capping at ``max_pages`` to
    avoid infinite loops on a misbehaving server.
    """
    import requests

    url = "http://www.cninfo.com.cn/new/hisAnnouncement/query"
    headers = {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Origin": "http://www.cninfo.com.cn",
        "Referer": "http://www.cninfo.com.cn/new/commonUrl/pageOfSearch?url="
        "disclosure/list/search",
        "User-Agent": "Mozilla/5.0",
    }
    se_date = (
        f"{date_str[:4]}-{date_str[4:6]}-{date_str[6:8]}~"
        f"{date_str[:4]}-{date_str[4:6]}-{date_str[6:8]}"
    )

    all_items: list[dict] = []
    max_pages = 50  # safety cap; 50 × 30 = 1500 rows is plenty for one day
    page_num = 1
    while page_num <= max_pages:
        body = {
            "stock": "",
            "tabName": "fulltext",
            "pageSize": 30,
            "pageNum": page_num,
            "column": "szse",
            "category": category,
            "plate": "",
            "seDate": se_date,
            "searchkey": "",
            "secid": "",
            "sortName": "",
            "sortType": "",
            "isHLtitle": "true",
        }
        try:
            r = requests.post(url, data=body, headers=headers, timeout=10)
            j = r.json()
        except Exception as e:
            log.warning("cninfo POST failed on page %d: %s", page_num, e)
            break
        items = j.get("announcements") or []
        if not items:
            break
        all_items.extend(items)
        total_pages = j.get("totalPages") or j.get("totalpages") or 0
        try:
            total_pages = int(total_pages)
        except (TypeError, ValueError):
            total_pages = 0
        if page_num >= total_pages or total_pages == 0:
            break
        page_num += 1
    return all_items


def ingest_regulatory(date: str) -> int:
    """监管函/问询函:写入 ``RegulatoryEvent(event_type='regulatory_letter')``。

    GC-3 waiver: this function POSTs cninfo directly because
    ``ak.stock_circular_an()`` does not exist in akshare 1.18.83. The
    substitution is documented in the design review as an explicit
    user-approved GC-3 deviation.
    """
    items = _cninfo_category_query(date)
    if not items:
        return 0

    rows = []
    for idx, a in enumerate(items):
        code = _safe_str(a.get("secCode"))
        title = _safe_str(a.get("announcementTitle"))
        if not (code and title):
            continue
        # Cninfo returns ``announcementTime`` as epoch milliseconds
        # (e.g. 1786542627000). Convert to ``YYYY-MM-DD``.
        ts_ms = a.get("announcementTime")
        norm_date = ""
        try:
            from datetime import datetime as _dt
            norm_date = _dt.fromtimestamp(int(ts_ms) / 1000).strftime("%Y%m%d")
        except Exception:
            pass
        if norm_date != date:
            continue
        title_hash = hashlib.sha1(title.encode("utf-8")).hexdigest()[:8]
        event_id = f"reg_{norm_date}_{code}_{title_hash}"
        rows.append(
            (
                event_id,
                code,
                "regulatory_letter",
                norm_date,
                title,
                "cninfo:category_jgcs_szsh",
                _now_naive(),
            )
        )
    if rows:
        executemany(
            """INSERT IGNORE INTO regulatoryevent
                  (eventId, code, eventType, eventDate, description, source, createdAt)
               VALUES (%s, %s, %s, %s, %s, %s, %s)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_monitor_list — placeholder; declared by the plan, no upstream source
# ---------------------------------------------------------------------------


def ingest_monitor_list() -> int:
    """重点监控名单(每周一刷新)。

    v1: no upstream API exposed; returns 0 by design. Task 6 will replace
    with a scrape of szse/sse announcements if/when needed.
    """
    return 0


# ---------------------------------------------------------------------------
# ingest_market_sentiment — eastmoney stock_zt_pool → MarketSentimentDaily
# ---------------------------------------------------------------------------


def _zt_breach_count(zt_df: pd.DataFrame, threshold: float = -0.5) -> int | None:
    """Number of stocks in zt pool whose intraday pct change is below threshold.
    """
    if zt_df is None or zt_df.empty:
        return None
    if "bz" in zt_df.columns:
        # 1 means 炸板 in eastmoney's encoding.
        return int(zt_df["bz"].astype(str).isin(["1", "1.0", "炸板"]).sum())
    for col in ("涨跌幅", "pct_change"):
        if col in zt_df.columns:
            return int((zt_df[col].astype(float) < threshold).sum())
    return None


def ingest_market_sentiment(date: str) -> int:
    """市场情绪(涨停数 / 炸板率 / 最高连板)→ ``MarketSentimentDaily``。

    akshare:
      * ``stock_zt_pool_em(date=date)``        — all 涨停 stocks (may be empty
        for non-trading days; today/yesterday pushes the proxy through).
      * ``stock_zt_pool_strong_em(date=date)`` — 连板 subset.
    """
    zt_df = _retry(ak.stock_zt_pool_em, date=date)
    zt_strong_df = _retry(ak.stock_zt_pool_strong_em, date=date)
    if zt_df is None or zt_df.empty:
        return 0

    limit_up_count = int(len(zt_df))
    breach_count = _zt_breach_count(zt_df)
    if breach_count is None:
        breach_count = 0
    blast_rate = breach_count / max(limit_up_count, 1)

    consecutive_max = 0
    if zt_strong_df is not None and not zt_strong_df.empty:
        for col in ("连板数", "lt", "consecutive"):
            if col in zt_strong_df.columns:
                v = _safe_float(zt_strong_df[col].max())
                if v is not None:
                    consecutive_max = int(v)
                break

    yesterday_lu_avg_ret: float | None = None
    try:
        prev_zt_df = _ak_call("stock_zt_pool_previous_em", date=date)
        if prev_zt_df is not None and not prev_zt_df.empty:
            for col in ("涨跌幅", "pct_chg", "changepercent"):
                if col in prev_zt_df.columns:
                    vals = pd.to_numeric(prev_zt_df[col], errors="coerce").dropna()
                    if not vals.empty:
                        yesterday_lu_avg_ret = float(vals.mean()) / 100.0
                    break
    except Exception as e:  # noqa: BLE001
        log.warning("stock_zt_pool_previous_em(%s) failed: %s", date, e)

    execute(
        """INSERT INTO marketsentimentdaily
              (tradeDate, limitUpCount, consecutiveMax, blastRate, yesterdayLuAvgRet, createdAt)
           VALUES (%s, %s, %s, %s, %s, %s)
           ON DUPLICATE KEY UPDATE
              limitUpCount = VALUES(limitUpCount),
              consecutiveMax = VALUES(consecutiveMax),
              blastRate = VALUES(blastRate),
              yesterdayLuAvgRet = COALESCE(VALUES(yesterdayLuAvgRet), yesterdayLuAvgRet)""",
        (date, limit_up_count, consecutive_max, blast_rate, yesterday_lu_avg_ret, _now_naive()),
    )
    return 1


# ---------------------------------------------------------------------------
# CLI: run a single ingest function from the command line
# ---------------------------------------------------------------------------


_CLI = {
    "lhb": ingest_lhb,
    "margin": ingest_margin,
    "sector": ingest_sector,
    "capital": ingest_capital_flow,
    "us_futures": ingest_us_futures,
    "announcements": ingest_announcements,
    "regulatory": ingest_regulatory,
    "monitor_list": lambda d: ingest_monitor_list(),
    "market_sentiment": ingest_market_sentiment,
}


if __name__ == "__main__":
    import argparse

    configure_network("factor_pipeline.ingest")
    ap = argparse.ArgumentParser()
    ap.add_argument("which", choices=sorted(_CLI.keys()))
    ap.add_argument(
        "--date",
        default=_today_str(),
        help="YYYYMMDD; defaults to today (only sensible for recent dates "
        "due to zt pool retention policy)",
    )
    args = ap.parse_args()

    fn = _CLI[args.which]
    n = fn(args.date)
    print(f"{args.which}({args.date}) -> {n} rows")
    # Show a sample so callers can verify without rerunning SQL.
    if args.which in ("lhb", "regulatory"):
        for r in query(
            "SELECT * FROM regulatoryevent WHERE eventDate=%s LIMIT 2",
            (args.date,),
        ):
            print(dict(r))
    elif args.which == "announcements":
        for r in query(
            "SELECT annId, code, annTime, annType, sentimentImpact, "
            "       timeImputed AS imputed, summary "
            "FROM announcement "
            "WHERE annTime LIKE %s LIMIT 3",
            (f"{args.date}%",),
        ):
            print(dict(r))
    elif args.which == "market_sentiment":
        rows = query(
            "SELECT * FROM marketsentimentdaily WHERE tradeDate=%s", (args.date,)
        )
        for r in rows:
            print(dict(r))
    elif args.which == "monitor_list":
        print("(no upstream source; v1 placeholder)")
    elif args.which in ("margin", "sector", "capital", "us_futures"):
        rows = query(
            "SELECT * FROM dailyfactor WHERE tradeDate=%s LIMIT 3",
            (args.date,),
        )
        for r in rows:
            print(dict(r))
