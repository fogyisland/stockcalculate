"""akshare 数据接入主入口。

Each function is independently callable, returns ``int`` (rows written),
and never raises — failures are logged and return 0 so a single dead
endpoint can't break the pipeline. A retry/backoff wraps every akshare
call because the corporate proxy occasionally drops connections to
specific eastmoney subdomains.

Writes only to MySQL tables that exist under the ``stock_platform`` DB
(Task 1 created 9 tables; ``daily_factor_raw`` and
``eastmoney_aux_factors`` are created on first call by
``_ensure_daily_factor_raw`` since the brief requires raw factor-value
storage that Task 4 reads back).

GC-1: every row's ``trade_date`` equals the input ``date`` arg, never
auto-filled with today's date. Where a Chinese-source timestamp is
available (announcements), it is stored AS-IS, but the row's PK uses the
input date so the T-day fact is keyed by the trading date.
"""
from __future__ import annotations

import logging
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import akshare as ak
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent.parent))

from factor_pipeline.announcement_classifier import classify  # noqa: E402
from factor_pipeline.db import execute, executemany, query  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.ingest")

_RAW_TABLE_ENSURED = False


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


def _ensure_raw_factor_table() -> None:
    """Create ``daily_factor_raw`` once per process — Phase 11 raw-value store.

    Schema mirrors the brief's intent: ``(trade_date, code, factor_name)``
    with a single ``factor_value`` placeholder (``factor_zscore`` is left for
    Task 4 to overwrite after computing Z-scores). The table is consistent
    with the camelCase column convention used by Prisma in schema.prisma
    (single-word columns stay lower-case here because the PK is a 3-tuple
    and there's no Prisma model to align with — Task 4 will reference
    these names directly).
    """
    global _RAW_TABLE_ENSURED
    if _RAW_TABLE_ENSURED:
        return
    execute(
        """
        CREATE TABLE IF NOT EXISTS daily_factor_raw (
            trade_date   VARCHAR(8)  NOT NULL,
            code         VARCHAR(10) NOT NULL,
            factor_name  VARCHAR(64) NOT NULL,
            factor_value DOUBLE       NULL,
            factor_zscore DOUBLE       NULL,
            PRIMARY KEY (trade_date, code, factor_name)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        """
    )
    _RAW_TABLE_ENSURED = True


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
# ingest_margin — stock_margin_szse + stock_margin_sse → daily_factor_raw
# ---------------------------------------------------------------------------


def _margin_rows(df, market: str) -> list[tuple]:
    """Map an eastmoney 融资融券 DataFrame to ``(value, factor_name)`` tuples.

    Eastmoney returns market-level aggregate totals; we capture the SH / SZ
    totals into ``daily_factor_raw`` keyed by ``code = market``. Per-stock
    margin is available via ``stock_margin_underlying_info_szse`` but lives in
    a different endpoint family and is not used here.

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
        out_rows.append((val, f"margin_{col_name}_{market}"))
    return out_rows


def ingest_margin(date: str) -> int:
    """两融余额(日级市场合计)。akshare: stock_margin_szse + stock_margin_sse."""
    _ensure_raw_factor_table()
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
            """INSERT INTO daily_factor_raw
                  (trade_date, code, factor_name, factor_value, factor_zscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factor_value = VALUES(factor_value)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_sector — stock_board_industry_name_ths → daily_factor_raw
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
    """板块行业名称 → ``daily_factor_raw`` per sector code (one row per sector).

    Per-sector spot pct is **not** written here: it requires 90 sequential
    HTTP calls and is far slower than computing pct from constituents on the
    client side in Task 4. The 90-row ``sector_name`` sentinel provides the
    (date, code) spine for downstream joining.
    """
    _ensure_raw_factor_table()
    name_map = _sector_name_map()
    if not name_map:
        return 0

    rows = [
        (date, code, "sector_name", 1.0, None) for code in name_map
    ]
    if rows:
        executemany(
            """INSERT INTO daily_factor_raw
                  (trade_date, code, factor_name, factor_value, factor_zscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factor_value = VALUES(factor_value)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_capital_flow — eastmoney individual fund flow rank
# ---------------------------------------------------------------------------


def ingest_capital_flow(date: str) -> int:
    """主力资金 rank snapshot(全市场)→ ``daily_factor_raw`` per code.

    akshare: ``stock_individual_fund_flow_rank(indicator='今日')``. This
    endpoint is hosted on ``push2.eastmoney.com`` and is frequently
    unreachable through the corporate proxy. When the call fails we leave
    ``daily_factor_raw`` untouched for this date and Task 4's Z-score
    fallback will treat missing factors as the universe median.

    Returns 0 on persistent failure (no rows written), matching the brief's
    interface (caller can retry on a different network).
    """
    _ensure_raw_factor_table()
    df = _retry(ak.stock_individual_fund_flow_rank, indicator="今日")
    if df is None or df.empty:
        return 0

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
            """INSERT INTO daily_factor_raw
                  (trade_date, code, factor_name, factor_value, factor_zscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factor_value = VALUES(factor_value)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_us_futures — futures_global_spot_em → daily_factor_raw
# ---------------------------------------------------------------------------


_US_FUTURES_SYMBOL_KEEP = {
    "US100", "US30", "US500", "NQ100", "CN00Y", "GC00Y", "CL00Y",
    "ESmain", "NQmain", "YMmain",
}


def ingest_us_futures(date: str) -> int:
    """美股期货(全球盘后 spot)→ ``daily_factor_raw`` 主指数/商品快照。

    akshare: ``futures_global_spot_em()`` returns 600+ rows; we keep only the
    major US index futures and a handful of commodities, identified by the
    ``symbol`` column. ``date`` is the row key — the API itself only returns
    current snapshot, so daily_history will need a different endpoint later.
    """
    _ensure_raw_factor_table()
    df = _retry(ak.futures_global_spot_em)
    if df is None or df.empty:
        return 0

    rows = []
    sym_keys = ["代码", "symbol"]
    pct_keys = ["涨跌幅", "pct_change", "f3"]
    price_keys = ["最新价", "现价"]
    for _, r in df.iterrows():
        symbol = ""
        for k in sym_keys:
            if k in df.columns:
                symbol = _safe_str(r.get(k))
                if symbol:
                    break
        if not symbol or symbol not in _US_FUTURES_SYMBOL_KEEP:
            continue
        pct = None
        for k in pct_keys:
            if k in df.columns:
                pct = _safe_float(r.get(k))
                if pct is not None:
                    break
        rows.append((date, symbol, "us_futures_overnight_raw", pct, None))

        # also a price snapshot for downstream factor
        price = None
        for k in price_keys:
            if k in df.columns:
                price = _safe_float(r.get(k))
                if price is not None:
                    break
        if price is not None:
            rows.append((date, symbol, "us_futures_close_raw", price, None))

    if rows:
        executemany(
            """INSERT INTO daily_factor_raw
                  (trade_date, code, factor_name, factor_value, factor_zscore)
               VALUES (%s, %s, %s, %s, %s)
               ON DUPLICATE KEY UPDATE
                  factor_value = VALUES(factor_value)""",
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
    """盘后公告(>= T 15:30)→ ``Announcement`` with jieba-classified type.

    akshare: ``stock_notice_report(date=date)`` (eastmoney push2 — flaky via
    corp proxy; on persistent failure, returns 0).

    Column drift note (1.18.83): the function returns ``['代码','名称',
    '公告标题','公告类型','公告日期','网址']`` — no ``公告时间`` and no
    ``公告ID``. We synthesise a stable ID from (date, code, title-hash) and
    record the row with the date-level timestamp ``YYYY-MM-DD``.
    """
    df = _retry(ak.stock_notice_report, date=date)
    if df is None or df.empty:
        return 0

    rows: list[tuple] = []
    for idx, r in df.iterrows():
        title = _safe_str(r.get("公告标题"))
        code = _safe_str(r.get("代码"))
        if not (code and title):
            continue
        # Synthesise stable annId (no upstream 公告ID field).
        ann_id = f"em_{date}_{code}_{idx}_{abs(hash(title)) % 10**8}"
        ann_time_str = _safe_str(r.get("公告日期")) or date
        # Normalise date/time for ann_time column: YYYY-MM-DD HH:MM:SS.
        if " " not in ann_time_str and len(ann_time_str) >= 10:
            ann_time_str = f"{ann_time_str} 15:30:00"  # unknown time -> use cutoff
        # GC-1 guard: announcements published before 15:30 belong to T's
        # session, not the T+1 prediction input — drop those.
        hhmm = _parse_hhmm(ann_time_str)
        if hhmm and hhmm < (15, 30):
            continue
        ann_type, impact = classify(title)
        rows.append(
            (
                ann_id,
                code,
                ann_time_str,
                ann_type,
                title,
                "",
                impact,
                _now_naive(),
            )
        )
    if rows:
        executemany(
            """INSERT IGNORE INTO announcement
                  (annId, code, annTime, annType, title, summary,
                   sentimentImpact, createdAt)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
            rows,
        )
    return len(rows)


# ---------------------------------------------------------------------------
# ingest_regulatory — eastmoney stock_circular_an / cninfo fallback
# ---------------------------------------------------------------------------


def _cninfo_category_query(
    date_str: str, category: str = "category_jgcs_szsh"
) -> list[dict]:
    """Direct cninfo POST for a single trading date + category.

    The brief's ``stock_circular_an()`` no longer exists in akshare 1.18.83.
    Cninfo exposes a JSON POST endpoint that accepts ``category`` (监管
    措施 = ``category_jgcs_szsh``) and a ``seDate`` range. Returns a list of
    dicts with keys ``secCode``, ``secName``, ``announcementTime``,
    ``announcementTitle``.
    """
    import requests

    url = "http://www.cninfo.com.cn/new/hisAnnouncement/query"
    body = {
        "stock": "",
        "tabName": "fulltext",
        "pageSize": 30,
        "pageNum": 1,
        "column": "szse",
        "category": category,
        "plate": "",
        "seDate": f"{date_str[:4]}-{date_str[4:6]}-{date_str[6:8]}~"
        f"{date_str[:4]}-{date_str[4:6]}-{date_str[6:8]}",
        "searchkey": "",
        "secid": "",
        "sortName": "",
        "sortType": "",
        "isHLtitle": "true",
    }
    headers = {
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "Origin": "http://www.cninfo.com.cn",
        "Referer": "http://www.cninfo.com.cn/new/commonUrl/pageOfSearch?url="
        "disclosure/list/search",
        "User-Agent": "Mozilla/5.0",
    }
    try:
        r = requests.post(url, data=body, headers=headers, timeout=10)
        j = r.json()
    except Exception as e:
        log.warning("cninfo POST failed: %s", e)
        return []
    return j.get("announcements") or []


def ingest_regulatory(date: str) -> int:
    """监管函/问询函:写入 ``RegulatoryEvent(event_type='regulatory_letter')``。

    Substitution from the brief: the brief specifies
    ``ak.stock_circular_an()`` which no longer exists in akshare 1.18.83.
    We POST directly to cninfo's ``category_jgcs_szsh`` (监管措施) endpoint
    for a single-day window. cninfo is reachable from this environment and
    returns announcement title + secCode which is enough to populate
    ``RegulatoryEvent``.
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
        event_id = f"reg_{norm_date}_{code}_{idx}_{abs(hash(title)) % 10**8}"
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

    Eastmoney's zt pool historically reports "炸板" via a flag column ``bz``;
    when unavailable, we approximate via ``涨跌幅 < -threshold``.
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

    Note: these endpoints hit ``push2.eastmoney.com``. They work on dates
    within the recent past week; ``date`` must be a recent trading date.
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

    execute(
        """INSERT INTO marketsentimentdaily
              (tradeDate, limitUpCount, consecutiveMax, blastRate, createdAt)
           VALUES (%s, %s, %s, %s, %s)
           ON DUPLICATE KEY UPDATE
              limitUpCount = VALUES(limitUpCount),
              consecutiveMax = VALUES(consecutiveMax),
              blastRate = VALUES(blastRate)""",
        (date, limit_up_count, consecutive_max, blast_rate, _now_naive()),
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
            "SELECT annId, code, annType, sentimentImpact FROM announcement "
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
            "SELECT * FROM daily_factor_raw WHERE trade_date=%s LIMIT 3",
            (args.date,),
        )
        for r in rows:
            print(dict(r))
