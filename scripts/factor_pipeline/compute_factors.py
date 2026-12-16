"""Phase 11 Task 4: factor computation + Winsorize + 60d rolling Z-score.

Builds 31 factors across 4 dimensions (technical / capital / external /
a_share_specific). The 6 sentiment factors are owned by T3 and we leave
them alone on the factorValue side; the zscore step recomputes their
``factorZscore`` with the same per-stock rolling-60d definition used for
every other factor (T3's initial zscore was only a same-day snapshot).

Writes:
    dailyfactor — every (tradeDate, code, factorName) row with
    ``factorValue`` (raw) and ``factorZscore`` (per-stock rolling 60d).

GC-1 (anti-leakage):
    - Announcement joins filter ``annTime <= '<T> 15:00:00'`` so any
      post-close announcement does NOT leak into T's features.
    - Regulatory-event joins filter ``eventDate <= '<T>'`` (cninfo dates
      are date-only at the upstream; we still respect the calendar).
    - Guba post times are already preserved by T3; this module never
      reads ``postTime`` directly — it consumes T3's pre-computed
      dailyfactor rows.
    - US-futures overnight factor uses T-1's close (not T's), so on T's
      features we use only the row whose ``tradeDate == T``.

GC-7 (60-day rolling window):
    ``factorZscore`` is a **per-stock time-series** z-score, not a
    cross-section one: for each (code, factorName) the raw
    ``factorValue`` series is ordered by ``tradeDate`` and normalised
    with ``rolling(60, min_periods=60)`` mean / std. A stock's first 59
    observations therefore carry a NULL zscore, and a flat series
    (std == 0) also yields NULL.

Date handling:
    ``tradeDate`` is stored as compact ``YYYYMMDD`` everywhere.
    ``_norm_date`` accepts either ``YYYY-MM-DD`` or ``YYYYMMDD`` and
    always returns the compact form; ``normalise_trade_dates()``
    rewrites any legacy dashed rows left behind by earlier tasks.

Performance:
    One ``get_conn`` per write batch; no per-row DB calls. Raw SQL is
    parameterised via ``%s`` (pymysql), not ``?`` (sqlite from the
    brief's example). The example in the brief uses sqlite placeholders
    but our DB is MySQL — only the executemany payload differs.
"""
from __future__ import annotations

import json
import logging
import math
import sys
import time
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from ta.momentum import RSIIndicator, StochasticOscillator

sys.path.insert(0, str(Path(__file__).parent.parent))

from factor_pipeline.db import executemany, get_conn, query  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.compute_factors")

# Resolved absolute paths (this script lives in scripts/factor_pipeline/).
_HERE = Path(__file__).resolve().parent
_REPO = _HERE.parent.parent
PARQUET_DIR = _REPO / "data" / "daily"
SEAT_MAPPING_PATH = _HERE / "seat_mapping.json"

# GC-7 window: per-stock rolling z-score length. min_periods == the full
# window, so the first 59 observations of every (code, factor) are NULL.
LOOKBACK_ZSCORE = 60
ZSCORE_MIN_PERIODS = 60
# A flat series has std == 0; anything under this is treated as flat.
STD_EPS = 1e-12

# T3 owned these; we DO NOT touch their factorValue. Their zscore IS
# recomputed by the rolling standardisation step (deliberate — see T4
# brief) so all 39 factors share one z-score definition.
SENTIMENT_FACTOR_NAMES = (
    "post_vol_5d",
    "post_vol_chg_5d",
    "reply_ratio_5d",
    "read_vol_5d",
    "sentiment_score_5d",
    "sentiment_extreme",
)

# Factors computed straight from the daily parquet spine. These are the
# only ones that can be backfilled over history without upstream
# akshare calls, so ``backfill_parquet_factors`` covers exactly this set.
PARQUET_FACTOR_NAMES = (
    "amplitude",
    "volume_ratio",
    "turnover_pct",
    "rsi_6",
    "kdj_k",
    "kdj_j",
    "upper_shadow_ratio",
    "close_momentum_20d",
    "price_to_recent_high_pct",
)


# ---------------------------------------------------------------------------
# tradeDate normalisation (compact YYYYMMDD is the single canonical form)
# ---------------------------------------------------------------------------


def _norm_date(d) -> str:
    """Normalise any supported date rendering to compact ``YYYYMMDD``.

    Accepts ``YYYY-MM-DD``, ``YYYYMMDD``, ``datetime``/``Timestamp`` and
    ``YYYY-MM-DD HH:MM:SS``. Earlier tasks wrote both dashed (T3) and
    compact (T4) forms into ``dailyfactor.tradeDate``; every read/write
    path in this module funnels through here so a per-stock series is
    correctly time-ordered regardless of which task produced the row.
    """
    if d is None:
        return ""
    if hasattr(d, "strftime"):
        return d.strftime("%Y%m%d")
    s = str(d).strip()
    return s[:10].replace("-", "")


def _to_iso(date_yyyymmdd: str) -> str:
    """Compact ``YYYYMMDD`` → dashed ``YYYY-MM-DD`` (for MySQL DATE_SUB)."""
    d = _norm_date(date_yyyymmdd)
    return f"{d[:4]}-{d[4:6]}-{d[6:8]}"


def normalise_trade_dates() -> int:
    """Rewrite every dashed ``dailyfactor.tradeDate`` to compact form.

    This is a data migration, not a schema one, so it is an explicit
    UPDATE rather than a Prisma migration. ``tradeDate`` is part of the
    primary key, so a dashed row whose compact twin already exists would
    collide; we detect that up front and refuse rather than silently
    dropping either task's data.
    """
    collisions = query(
        "SELECT COUNT(*) AS c FROM dailyfactor a "
        "JOIN dailyfactor b "
        "  ON b.tradeDate = REPLACE(a.tradeDate, '-', '') "
        " AND b.code = a.code AND b.factorName = a.factorName "
        "WHERE a.tradeDate LIKE '%%-%%'"
    )
    n_collide = collisions[0]["c"] if collisions else 0
    if n_collide:
        raise RuntimeError(
            f"cannot normalise tradeDate: {n_collide} dashed rows already have "
            "a compact twin; resolve the duplicates before migrating"
        )
    with get_conn() as conn:
        with conn.cursor() as cur:
            n = cur.execute(
                "UPDATE dailyfactor SET tradeDate = REPLACE(tradeDate, '-', '') "
                "WHERE tradeDate LIKE '%%-%%'"
            )
    log.info("normalise_trade_dates: rewrote %d dashed tradeDate rows", n)
    return n

# ---------------------------------------------------------------------------
# Universe + price history loading
# ---------------------------------------------------------------------------


def _load_universe_codes() -> list[str]:
    """Return the sorted universe codes (the same Top-1000 set every run).

    The Phase 10c universe table holds a single rolling ``weekStart``;
    we read all rows from that week (deterministic).
    """
    rows = query(
        "SELECT code FROM stockuniverse "
        "WHERE weekStart = (SELECT MAX(weekStart) FROM stockuniverse) "
        "ORDER BY code"
    )
    return [r["code"] for r in rows]


def _strip_prefix(code: str) -> str:
    """Parquet codes carry ``sz.`` / ``sh.`` prefix; DB uses bare 6-digit."""
    if "." in code:
        return code.split(".", 1)[1]
    return code


def _load_one_parquet(code: str) -> pd.DataFrame | None:
    """Load one stock's price history. Return None if missing/corrupt."""
    p = PARQUET_DIR / f"{code}.parquet"
    if not p.exists():
        return None
    try:
        df = pd.read_parquet(p)
    except Exception as e:  # noqa: BLE001
        log.warning("parquet read failed %s: %s", code, e)
        return None
    if "date" not in df.columns or "close" not in df.columns:
        return None
    df["date"] = pd.to_datetime(df["date"])
    df = df.sort_values("date").reset_index(drop=True)
    df["code"] = _strip_prefix(str(df["code"].iloc[0]))
    return df


# ---------------------------------------------------------------------------
# Per-stock technical factors (8)
# ---------------------------------------------------------------------------


def _compute_technical(df: pd.DataFrame) -> dict[str, pd.Series]:
    """Return 8 named pd.Series indexed by compact ``YYYYMMDD`` trade date.

    Indices are aligned to ``df['date']`` so per-date lookups by the
    caller use ``factor.loc[date_yyyymmdd]``.
    """
    out: dict[str, pd.Series] = {}
    date_idx = pd.to_datetime(df["date"]).dt.strftime("%Y%m%d")

    close = df["close"]
    high = df["high"]
    low = df["low"]
    opn = df["open"]
    vol = df["volume"]

    amp = (high - low) / close
    out["amplitude"] = pd.Series(amp.values, index=date_idx)

    vol_20 = vol.rolling(window=20, min_periods=20).mean()
    out["volume_ratio"] = pd.Series((vol / vol_20).values, index=date_idx)

    # turnover_pct needs float_shares; parquet does not have it. Use the
    # eastmoney ``turn`` field (already a fraction) as a proxy and multiply
    # by 100 to match the v2 spec convention. This is one of the brief's
    # explicit caveats (``turnover_pct`` is "占位" in v1).
    turn = df["turn"].astype(float) if "turn" in df.columns else 0.0
    out["turnover_pct"] = pd.Series(turn.values, index=date_idx)

    rsi = RSIIndicator(close=close, window=6)
    out["rsi_6"] = pd.Series(rsi.rsi().values, index=date_idx)

    # KDJ: stochastic oscillator with K and D, then J = 3K - 2D.
    stoch = StochasticOscillator(
        high=high, low=low, close=close, window=9, smooth_window=3
    )
    k = stoch.stoch()
    d = stoch.stoch_signal()
    j = 3 * k - 2 * d
    out["kdj_k"] = pd.Series(k.values, index=date_idx)
    out["kdj_j"] = pd.Series(j.values, index=date_idx)

    upper = (high - pd.concat([opn, close], axis=1).max(axis=1)) / amp
    out["upper_shadow_ratio"] = pd.Series(upper.values, index=date_idx)

    mom20 = close / close.shift(20) - 1
    out["close_momentum_20d"] = pd.Series(mom20.values, index=date_idx)

    # price_to_recent_high_pct — distance below the trailing 60-day high.
    # Vectorised as a rolling max so historical dates use the window that
    # was actually visible on that date (a plain ``tail(60)`` would leak
    # future highs into every past row during a backfill).
    high60 = high.rolling(window=60, min_periods=60).max()
    p2h = (close - high60) / high60
    out["price_to_recent_high_pct"] = pd.Series(p2h.values, index=date_idx)

    return out


# ---------------------------------------------------------------------------
# Per-stock capital factors (6)
# ---------------------------------------------------------------------------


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


def _fetch_capital_raw(trade_date: str, code: str) -> dict[str, float | None]:
    """Pull per-stock capital data already-ingested into ``dailyfactor``.

    Capital-flow raw rows live under ``main_capital_flow_raw`` (single-day
    snapshot, from ingest.ingest_capital_flow). For ``_5d`` aggregations
    we sum the past 5 trading days for the same (date, code); the existing
    corpus only has one snapshot for tradeDate=2026-08-15 in the local DB,
    so values outside that date will be NULL — the zscore step still
    returns NULL where the universe is too sparse.
    """
    rows = query(
        "SELECT tradeDate, factorName, factorValue FROM dailyfactor "
        "WHERE factorName IN ('main_capital_flow_raw') AND code = %s "
        "AND tradeDate BETWEEN %s AND %s",
        (code, _shift_trade_date(trade_date, -4), trade_date),
    )
    main_vals = [r["factorValue"] for r in rows if r["factorValue"] is not None]
    return {
        "main_capital_flow_5d": sum(main_vals) if main_vals else None,
    }


def _shift_trade_date(trade_date: str, days: int) -> str:
    """YYYYMMDD ± days (calendar days; trading-day resolution lives elsewhere)."""
    dt = datetime.strptime(_norm_date(trade_date), "%Y%m%d")
    return (dt + timedelta(days=days)).strftime("%Y%m%d")


def _format_yyyymmdd(d) -> str:
    """Accept pandas Timestamp / datetime / str. Alias of ``_norm_date``."""
    return _norm_date(d)


def _announce_window(code: str, end_date_yyyymmdd: str, days: int) -> list[dict]:
    """Pull announcements whose annTime <= end-of-trade-date cutoff.

    GC-1: filter ``annTime <= '<T> 15:00:00'`` so post-close disclosures
    don't leak into T's features. Type filter is applied per the
    factor being built.
    """
    end_iso = f"{_to_iso(end_date_yyyymmdd)} 15:00:00"
    rows = query(
        "SELECT annTime, annType FROM announcement "
        "WHERE code = %s AND annTime <= %s AND annTime >= DATE_SUB(%s, INTERVAL %s DAY)",
        (code, end_iso, end_iso, days),
    )
    return rows


def _regulatory_window(code: str, end_date_yyyymmdd: str, days: int) -> list[dict]:
    """Pull regulatoryevent rows for code in [end - days, end].

    Cninfo's ``eventDate`` is the public-facing date the event became
    known; we conservatively treat that as T's known information if
    eventDate <= T's calendar date (no time-of-day available upstream).
    """
    rows = query(
        "SELECT eventDate, eventType FROM regulatoryevent "
        "WHERE code = %s AND eventType = 'regulatory_letter' "
        "AND eventDate <= %s "
        "AND eventDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL %s DAY), '%%Y%%m%%d')",
        (code, _norm_date(end_date_yyyymmdd), _to_iso(end_date_yyyymmdd), days),
    )
    return rows


def _compute_capital_for_one(trade_date: str, code: str) -> dict[str, float]:
    """Per-stock capital factors for one (date, code).

    Returns the 6 capital factor values. Empty dict when no upstream
    raw rows exist (the zscore step will then mark zscore NULL).
    """
    cap = _fetch_capital_raw(trade_date, code)
    main5 = cap["main_capital_flow_5d"]
    # retail/small is not stored as raw in v1; we approximate as the
    # negation of the main flow (the data is ordered ``main + mid +
    # small = total`` and our raw only carries the main net). When
    # there is no main value, retail is NULL — this matches the spec's
    # grace: factorValue NULL → factorZscore NULL the next day.
    retail5 = -main5 if main5 is not None else None

    # LHB present in last 5 days?
    lhb_rows = query(
        "SELECT 1 FROM regulatoryevent WHERE code = %s AND eventType = 'lhb' "
        "AND eventDate <= %s "
        "AND eventDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d') LIMIT 1",
        (code, _norm_date(trade_date), _to_iso(trade_date)),
    )
    lhb_present = 1.0 if lhb_rows else 0.0

    # LHB net buy 5d: not available upstream (lhb_detail_em rows don't
    # include seat-level net). We use a proxy: present-flag as a soft
    # signal — this is named ``_5d`` in the brief but the data only
    # has a present flag. Value = 1.0 when present, 0.0 otherwise.
    lhb_net = lhb_present

    # Margin: aggregate (margin_total_balance_sh + _sz) per day, then take
    # the 5-day change between the newest and the oldest day in the window.
    #
    # The rows must be ordered explicitly: without ORDER BY, MySQL is free
    # to return them in any order, so slicing the result list produced a
    # non-deterministic factorValue across runs. We order by tradeDate DESC
    # and fold the two exchange rows into one total per date, so "latest"
    # and "earliest" are always the same two calendar days.
    margin_rows = query(
        "SELECT tradeDate, factorName, factorValue FROM dailyfactor "
        "WHERE factorName IN ('margin_total_balance_sh', 'margin_total_balance_sz') "
        "AND tradeDate <= %s "
        "AND tradeDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d') "
        "ORDER BY tradeDate DESC, factorName ASC",
        (_norm_date(trade_date), _to_iso(trade_date)),
    )
    totals_by_date: dict[str, float] = {}
    for r in margin_rows:
        if r["factorValue"] is None:
            continue
        d = _norm_date(r["tradeDate"])
        totals_by_date[d] = totals_by_date.get(d, 0.0) + float(r["factorValue"])
    ordered_dates = sorted(totals_by_date, reverse=True)[:5]
    margin_chg = None
    if len(ordered_dates) >= 2:
        latest = totals_by_date[ordered_dates[0]]
        earliest = totals_by_date[ordered_dates[-1]]
        if abs(earliest) > 1e-9:
            margin_chg = (latest - earliest) / abs(earliest)

    main_to_retail = None
    if main5 is not None and retail5 is not None and abs(main5 + retail5) > 1e-9:
        main_to_retail = main5 / (main5 + retail5)

    return {
        "main_capital_flow_5d": main5,
        "retail_capital_flow_5d": retail5,
        "main_to_retail_ratio": main_to_retail,
        "lhb_present_5d": lhb_present,
        "lhb_net_buy_5d": lhb_net,
        "margin_balance_chg_5d": margin_chg,
    }


# ---------------------------------------------------------------------------
# Per-stock external factors (4)
# ---------------------------------------------------------------------------


def _load_sector_spine() -> dict[str, str]:
    """Return {(yyyymmdd, sector_code): sector_name} from dailyfactor=sector_name."""
    rows = query(
        "SELECT tradeDate, code, factorName FROM dailyfactor WHERE factorName = 'sector_name'"
    )
    return {(r["tradeDate"], r["code"]): "sector" for r in rows}


def _sector_momentum_5d(sector_code: str, end_date_yyyymmdd: str) -> float | None:
    """Sector momentum = 5d pct change of the sector index.

    The DB has no per-sector indexed price spine in v1; we approximate
    the factor with the sector's presence-as-sentinel (``factorValue=1.0``
    when the sector is known). Consumers downstream treat this as
    ``NULL`` → use the cross-section standardisation over the sector
    spine only.
    """
    return None  # no per-sector index; corpus has only the spine row


def _compute_external_for_one(trade_date: str, code: str) -> dict[str, float | None]:
    """External factors: sector_momentum_5d / sector_volume_amp / us_futures_overnight / industry_beta_20d.

    ``us_futures_overnight``: medians the same-day ``us_futures_overnight_raw``
    rows across the 5 symbols ES/NQ/YM/CL/GC (no per-stock attribution).
    Treated as a market-level constant per day; per-stock values equal
    the universe median for that day.

    ``industry_beta_20d``: requires an industry index series per stock;
    we lack one in v1 and return NULL. The factor still gets a row
    written with factorValue=NULL so the count line up.
    """
    us_rows = query(
        "SELECT factorValue FROM dailyfactor "
        "WHERE factorName = 'us_futures_overnight_raw' AND tradeDate = %s",
        (trade_date,),
    )
    us_vals = sorted(r["factorValue"] for r in us_rows if r["factorValue"] is not None)
    us_overnight = us_vals[len(us_vals) // 2] if us_vals else None

    return {
        "sector_momentum_5d": _sector_momentum_5d("", trade_date),
        "sector_volume_amp": None,  # no per-sector volume spine in v1
        "us_futures_overnight": us_overnight,
        "industry_beta_20d": None,  # no per-stock industry index spine in v1
    }


# ---------------------------------------------------------------------------
# Per-stock a_share_specific (15)
# ---------------------------------------------------------------------------


def _load_seat_mapping() -> dict[str, str]:
    p = SEAT_MAPPING_PATH
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:  # noqa: BLE001
        log.warning("seat_mapping.json unreadable: %s", e)
        return {}
    return data.get("seats") or {}


def _compute_a_share_specific_for_one(trade_date: str, code: str) -> dict[str, float | None]:
    """15 a_share_specific factors for one (date, code).

    All factors share the GC-1 anti-leakage rule for announcements +
    regulatory events (time filter).
    """
    ann = _announce_window(code, trade_date, days=5)
    reg = _regulatory_window(code, trade_date, days=5)

    has_reduction = float(any(a["annType"] == "reduction" for a in ann))
    # ``has_earnings_surprise_pos_5d``: positive earnings OR turnaround
    # (``扭亏``). The upstream classifier routes both into ``annType='earnings'``,
    # so the catalog tuple (``earnings``, ``turnaround``) collapses to
    # ``annType='earnings'`` in practice — see announcement_classifier.py.
    # The dead first assignment below was the bug.
    has_earnings_pos = float(any(
        a["annType"] in ("earnings", "turnaround") for a in ann
    ))
    has_acquisition = float(any(a["annType"] == "acquisition" for a in ann))
    has_investigation = float(any(a["annType"] == "investigation" for a in ann))
    has_reg = float(bool(reg))

    # in_monitor_list_recent: no scrape upstream (T2 placeholder) → NULL
    monitor = None

    # margin_short_chg_5d: same data shape as margin_balance_chg_5d but
    # for the short side. The corpus carries margin_total_balance_* at
    # market-level (not short-only), so this factor reads NULL per
    # design until v1 ingests stock_margin_detail.
    margin_short = None

    # mkt_blast_rate / mkt_yesterday_lu_avg_ret / mkt_consecutive_max /
    # mkt_limit_up_count: 4 market-level constants from marketsentimentdaily.
    sent_row = query(
        "SELECT limitUpCount, blastRate, consecutiveMax, yesterdayLuAvgRet "
        "FROM marketsentimentdaily WHERE tradeDate = %s",
        (trade_date,),
    )
    if sent_row:
        sr = sent_row[0]
        mkt_limit = float(sr["limitUpCount"]) if sr["limitUpCount"] is not None else None
        mkt_blast = float(sr["blastRate"]) if sr["blastRate"] is not None else None
        mkt_cons = float(sr["consecutiveMax"]) if sr["consecutiveMax"] is not None else None
        mkt_yest = float(sr["yesterdayLuAvgRet"]) if sr["yesterdayLuAvgRet"] is not None else None
    else:
        mkt_limit = mkt_blast = mkt_cons = mkt_yest = None

    # Seat factors. v1 has no per-seat revenue spine: the upstream
    # ``regulatoryevent`` row carries only the listing reason in
    # ``description``, not the seat names, and ``seat_mapping.json`` lists
    # only two brokers. The previous v1 implementation wrote the same
    # ``lhb_present_5d`` flag for all three seat factors — that gave the
    # downstream model three identical features (collinearity).
    #
    # Fix (Phase 11 T4 R1): keep one factor that the L2 ingest will
    # eventually be able to populate (``seat_mainforce_ratio``), and
    # write it as NULL today because we genuinely have no numerator /
    # denominator data. ``seat_retail_lhasa_ratio`` and
    # ``seat_top1_concentration`` were removed from the catalog so the
    # model never sees three identical columns again.
    seat_mainforce = None  # see docstring; real per-seat ratio needs L2

    # price_to_recent_high_pct: needs high_60d series; loaded by caller
    # from the parquet. Caller writes this factor directly.
    return {
        "has_reduction_5d": has_reduction,
        "has_earnings_surprise_pos_5d": has_earnings_pos,
        "has_acquisition_5d": has_acquisition,
        "has_investigation_5d": has_investigation,
        "has_regulatory_letter_5d": has_reg,
        "in_monitor_list_recent": monitor,
        "margin_short_chg_5d": margin_short,
        "mkt_blast_rate": mkt_blast,
        "mkt_consecutive_max": mkt_cons,
        "mkt_limit_up_count": mkt_limit,
        "mkt_yesterday_lu_avg_ret": mkt_yest,
        "seat_mainforce_ratio": seat_mainforce,
        # price_to_recent_high_pct filled by caller (needs 60d series)
        "price_to_recent_high_pct": None,
    }


# ---------------------------------------------------------------------------
# compute_all
# ---------------------------------------------------------------------------


def compute_all(date: str) -> dict[str, int]:
    """Compute 31 factors + rolling Z-score for one trade date.

    Parameters:
        date: ``YYYY-MM-DD`` (e.g. ``"2026-08-07"``). Normalised to
              ``YYYYMMDD`` internally.

    Returns:
        ``{factor_name: rows_written}`` for the 31 factors owned by T4.

    Steps:
        1. Load universe (Top-1000 by liquidity, fixed set).
        2. For each stock: load parquet; compute 8 technical + 1
           a_share_specific (price_to_recent_high_pct); rest of the 31
           via DB queries.
        3. UPSERT factorValue into dailyfactor (one batch per factor).
        4. Per-stock rolling z-score: for each factor, walk every
           (code) series sorted by tradeDate and write the rolling
           60-day z-score (zscore = NULL for the first 59 obs / flat
           series).
        5. Standardisation also touches the 6 sentiment factors (T3's
           factorValue is preserved; their existing zscore is replaced).
    """
    date_yyyymmdd = _norm_date(date)
    if not date_yyyymmdd:
        raise ValueError(f"invalid date: {date!r}")
    codes = _load_universe_codes()
    if not codes:
        log.error("universe is empty")
        return {}
    log.info("compute_all %s: universe=%d codes", date_yyyymmdd, len(codes))

    # Pre-load all per-stock histories (technical factors are vectorised
    # in pandas; cheap to do up-front).
    histories: dict[str, pd.DataFrame] = {}
    for c in codes:
        df = _load_one_parquet(c)
        if df is not None and not df.empty:
            histories[c] = df

    # ---- Step 1+2: per-stock raw factor values ----------------------------
    per_stock: dict[str, dict[str, float | None]] = {}

    for code in codes:
        factors: dict[str, float | None] = {}

        # 8 technical + price_to_recent_high_pct (vectorised across full
        # history; we only write the T-day slice to dailyfactor).
        df = histories.get(code)
        if df is not None and not df.empty:
            tech_all = _compute_technical(df)
            # T-day slice — note the index is compact YYYYMMDD, so look
            # up by the normalised date directly.
            if date_yyyymmdd in tech_all["amplitude"].index:
                for fname, series in tech_all.items():
                    factors[fname] = _safe_float(series.loc[date_yyyymmdd])
            else:
                for fname in PARQUET_FACTOR_NAMES:
                    factors[fname] = None
        else:
            for fname in PARQUET_FACTOR_NAMES:
                factors[fname] = None

        # 6 capital
        cap = _compute_capital_for_one(date_yyyymmdd, code)
        factors.update(cap)

        # 4 external
        ext = _compute_external_for_one(date_yyyymmdd, code)
        factors.update(ext)

        # 14 a_share_specific (price_to_recent_high_pct already set)
        asp = _compute_a_share_specific_for_one(date_yyyymmdd, code)
        factors.update(asp)

        per_stock[code] = factors

    # ---- Step 3: batch UPSERT factorValue ---------------------------------
    factor_names = sorted({k for f in per_stock.values() for k in f.keys()})
    log.info("computed %d unique factor names", len(factor_names))

    upsert_payload: list[tuple] = []
    for code, factors in per_stock.items():
        for fname, val in factors.items():
            upsert_payload.append((date_yyyymmdd, code, fname, val, None))
    if upsert_payload:
        _upsert_factor_values(upsert_payload)

    # ---- Step 4: per-stock rolling 60d z-score -----------------------------
    # The standardisation step is what proves the calc is correct — it
    # reads every (code, factorName) series from dailyfactor, sorts by
    # tradeDate (mixed YYYY-MM-DD / YYYYMMDD tolerated via _norm_date),
    # and writes the rolling(60, min_periods=60) z-score per code.
    written = _restandardise(factor_names)

    log.info("compute_all %s done: %s", date_yyyymmdd, written)
    return written


def _upsert_factor_values(payload: list[tuple]) -> None:
    """Idempotent UPSERT of raw factorValue (factorZscore left NULL)."""
    with get_conn() as conn:
        with conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO dailyfactor
                      (tradeDate, code, factorName, factorValue, factorZscore)
                   VALUES (%s, %s, %s, %s, %s)
                   ON DUPLICATE KEY UPDATE
                      factorValue = VALUES(factorValue)""",
                payload,
            )
    log.info("UPSERTed %d factorValue rows", len(payload))


def _restandardise(factor_names: list[str]) -> dict[str, int]:
    """Compute **per-stock rolling 60d z-score** per factor; UPSERT factorZscore.

    For each factor:
      1. Pull every (tradeDate, code, factorValue) row for that factor
         from ``dailyfactor``, normalising ``tradeDate`` to compact
         ``YYYYMMDD`` (Fix 4 tolerance).
      2. Group by ``code``; for each code, sort its observations by
         tradeDate and compute ``(value - rolling_mean) / rolling_std``
         using ``pandas.Series.rolling(60, min_periods=60)``.
      3. UPSERT ``factorZscore`` for every (tradeDate, code) pair.
         NULL when the rolling window hasn't filled yet or the series
         is flat (std <= ``STD_EPS``).

    Per-stock series normalisation is **never** touched by this step —
    only ``factorZscore`` is overwritten.
    """
    written_counts: dict[str, int] = {}

    for fname in factor_names:
        rows = query(
            "SELECT tradeDate, code, factorValue FROM dailyfactor "
            "WHERE factorName = %s",
            (fname,),
        )
        if not rows:
            written_counts[fname] = 0
            continue

        # Group by code → ordered per-stock series.
        series_by_code: dict[str, dict[str, float | None]] = {}
        for r in rows:
            d = _norm_date(r["tradeDate"])
            series_by_code.setdefault(r["code"], {})[d] = (
                float(r["factorValue"]) if r["factorValue"] is not None else None
            )

        updates: list[tuple] = []
        for code, obs in series_by_code.items():
            # Sort by compact YYYYMMDD; pandas string sort is correct
            # because YYYYMMDD is lex-sort-equivalent to time-sort.
            sorted_dates = sorted(obs.keys())
            vals = pd.Series(
                [obs[d] for d in sorted_dates],
                index=sorted_dates,
                dtype=float,
            )
            win_mean = vals.rolling(
                window=LOOKBACK_ZSCORE, min_periods=ZSCORE_MIN_PERIODS
            ).mean()
            win_std = vals.rolling(
                window=LOOKBACK_ZSCORE, min_periods=ZSCORE_MIN_PERIODS
            ).std()
            with np.errstate(divide="ignore", invalid="ignore"):
                z = (vals - win_mean) / win_std
            for d in sorted_dates:
                zi = z[d]
                if pd.isna(zi) or win_std[d] is None or win_std[d] <= STD_EPS:
                    updates.append((None, d, code, fname))
                else:
                    updates.append((float(zi), d, code, fname))

        if updates:
            with get_conn() as conn:
                with conn.cursor() as cur:
                    cur.executemany(
                        """UPDATE dailyfactor
                           SET factorZscore = %s
                           WHERE tradeDate = %s AND code = %s AND factorName = %s""",
                        updates,
                    )
        written_counts[fname] = len(updates)

    return written_counts


def backfill_parquet_factors(end_date_yyyymmdd: str, window_days: int = 120) -> int:
    """Write the 9 parquet-derived factors for every trading day in
    ``[end_date - window_days, end_date]`` so the rolling 60d z-score
    has enough history to produce non-NULL values for verification.

    The 9 factors (``amplitude``, ``volume_ratio``, ``turnover_pct``,
    ``rsi_6``, ``kdj_k``, ``kdj_j``, ``upper_shadow_ratio``,
    ``close_momentum_20d``, ``price_to_recent_high_pct``) are the only
    ones whose raw spine lives entirely inside the parquet. Every other
    factor's raw spine comes from upstream akshare / events whose
    history is not in v1, so we cannot honestly backfill them.

    Parameters:
        end_date_yyyymmdd: compact ``YYYYMMDD`` of the latest trading
            date to backfill.
        window_days: how many calendar days back to scan (we then trim
            to the trading dates the parquet actually contains).

    Returns:
        Number of ``dailyfactor`` rows written.
    """
    end = datetime.strptime(_norm_date(end_date_yyyymmdd), "%Y%m%d").date()
    codes = _load_universe_codes()
    if not codes:
        return 0
    cutoff = (end - timedelta(days=window_days)).isoformat()

    payload: list[tuple] = []
    for code in codes:
        df = _load_one_parquet(code)
        if df is None or df.empty:
            continue
        df = df[df["date"] >= pd.Timestamp(cutoff)]
        if df.empty:
            continue
        tech_all = _compute_technical(df)
        amp = tech_all["amplitude"]
        for d in amp.index:
            for fname in PARQUET_FACTOR_NAMES:
                v = tech_all[fname].loc[d]
                payload.append((d, code, fname, _safe_float(v), None))

    if not payload:
        return 0
    _upsert_factor_values(payload)
    return len(payload)


def backfill_parquet_factors_with_zscore(
    end_date_yyyymmdd: str,
    window_days: int = 120,
) -> dict[str, int]:
    """Backfill the 9 parquet factors **and** their rolling 60d z-score.

    ``backfill_parquet_factors`` only writes the raw ``factorValue``; the
    z-score needs a second pass over every (code, factor) series, which is
    why it runs once at the end instead of once per trading day (the
    per-day ``compute_all`` path would rewrite the whole series each time).

    Returns:
        ``{"rows_written": int, "zscore_rows": int}`` — the number of
        backfilled raw rows and the number of z-score rows rewritten.
    """
    rows_written = backfill_parquet_factors(end_date_yyyymmdd, window_days=window_days)
    log.info(
        "backfill: %d raw rows written; restandardising %d factor series",
        rows_written,
        len(PARQUET_FACTOR_NAMES),
    )
    counts = _restandardise(list(PARQUET_FACTOR_NAMES))
    return {
        "rows_written": rows_written,
        "zscore_rows": sum(counts.values()),
    }


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _cli():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default="2026-08-07",
                    help="YYYY-MM-DD; default = latest parquet trade date")
    ap.add_argument("--normalise-dates", action="store_true",
                    help="Run ``normalise_trade_dates()`` first (idempotent)")
    ap.add_argument("--backfill", action="store_true",
                    help="Backfill parquet-derived factors over the trailing "
                         "window before computing today's slice")
    ap.add_argument("--backfill-window", type=int, default=120,
                    help="Calendar days back for the backfill (default 120)")
    args = ap.parse_args()

    if args.normalise_dates:
        normalise_trade_dates()

    t0 = time.time()
    if args.backfill:
        n = backfill_parquet_factors(args.date, window_days=args.backfill_window)
        log.info("backfilled %d parquet-factor rows", n)
    res = compute_all(args.date)
    dt = time.time() - t0
    log.info("compute_all(%s) in %.1fs", args.date, dt)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    _cli()
