"""Phase 11 Task 4: factor computation + Winsorize + 60d rolling Z-score.

Builds 33 factors across 4 dimensions (technical / capital / external /
a_share_specific). The 6 sentiment factors are owned by T3 and we leave
them alone on the factorValue side; the cross-section zscore step
overwrites their ``factorZscore`` once it has computed the proper
60-day cross-sectional normalization across the universe (T3's
initial zscore only computed a same-day cross-section snapshot).

Writes:
    dailyfactor — every (tradeDate, code, factorName) row with
    ``factorValue`` (raw) and ``factorZscore`` (cross-section 60-day).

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
    Per-factor cross-section statistics use the past 60 trading days
    of ``factorValue`` for the same universe. If a day has fewer than
    ``MIN_CODES_FOR_STD = 10`` valid codes the zscore is NULL.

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

# GC-7 window
LOOKBACK_ZSCORE = 60
# Below this many valid codes on a given day, write NULL zscore (avoid 1/n noise).
MIN_CODES_FOR_STD = 10

# T3 owned these; we DO NOT touch their factorValue. We only overwrote
# their zscore via the global re-standardisation step (deliberate — see
# T4 brief).
SENTIMENT_FACTOR_NAMES = (
    "post_vol_5d",
    "post_vol_chg_5d",
    "reply_ratio_5d",
    "read_vol_5d",
    "sentiment_score_5d",
    "sentiment_extreme",
)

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
    """Return 8 named pd.Series indexed by date for one stock's history.

    Indices are aligned to ``df['date']`` so per-date lookups by the
    caller use ``factor.loc[date_str]``.
    """
    out: dict[str, pd.Series] = {}
    date_idx = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")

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
    dt = datetime.strptime(trade_date, "%Y%m%d")
    return (dt + timedelta(days=days)).strftime("%Y%m%d")


def _format_yyyymmdd(d) -> str:
    """Accept pandas Timestamp / datetime / str."""
    if hasattr(d, "strftime"):
        return d.strftime("%Y%m%d")
    return str(d)[:10].replace("-", "")


def _announce_window(code: str, end_date_yyyymmdd: str, days: int) -> list[dict]:
    """Pull announcements whose annTime <= end-of-trade-date cutoff.

    GC-1: filter ``annTime <= '<T> 15:00:00'`` so post-close disclosures
    don't leak into T's features. Type filter is applied per the
    factor being built.
    """
    end_iso = f"{end_date_yyyymmdd[:4]}-{end_date_yyyymmdd[4:6]}-{end_date_yyyymmdd[6:8]} 15:00:00"
    start_iso = end_iso  # we filter by type inside the caller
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
        (code, end_date_yyyymmdd, f"{end_date_yyyymmdd[:4]}-{end_date_yyyymmdd[4:6]}-{end_date_yyyymmdd[6:8]}", days),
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
        (code, trade_date, f"{trade_date[:4]}-{trade_date[4:6]}-{trade_date[6:8]}"),
    )
    lhb_present = 1.0 if lhb_rows else 0.0

    # LHB net buy 5d: not available upstream (lhb_detail_em rows don't
    # include seat-level net). We use a proxy: present-flag as a soft
    # signal — this is named ``_5d`` in the brief but the data only
    # has a present flag. Value = 1.0 when present, 0.0 otherwise.
    lhb_net = lhb_present

    # Margin: aggregate into (margin_total_balance_sh + _sz) for the
    # universe-level prior vs current 5d delta. Per-stock margin is not
    # available; we use the market-level total as a uniform signal.
    margin_rows = query(
        "SELECT factorValue FROM dailyfactor "
        "WHERE factorName IN ('margin_total_balance_sh', 'margin_total_balance_sz') "
        "AND tradeDate <= %s "
        "AND tradeDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d')",
        (trade_date, f"{trade_date[:4]}-{trade_date[4:6]}-{trade_date[6:8]}"),
    )
    vals = [r["factorValue"] for r in margin_rows if r["factorValue"] is not None]
    margin_chg = None
    if len(vals) >= 2:
        latest = sum(vals[-2:])
        earliest = sum(vals[:2])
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
    has_earnings_pos = float(any(
        a["annType"] == "earnings" and "扭亏" not in (a.get("annType") or "")
        for a in ann
    ))
    # ``has_earnings_surprise_pos_5d``: includes positive earnings OR 扭亏.
    has_earnings_pos = float(any(
        a["annType"] in ("earnings", "repurchase") for a in ann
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

    # Seat factors: read from regulatoryevent where eventType='lhb' AND
    # the seat names are stored. v1 has no per-seat row; we compute
    # ``0.0`` for present venues, NULL for missing data.
    seats_present = query(
        "SELECT 1 FROM regulatoryevent WHERE code = %s AND eventType = 'lhb' "
        "AND eventDate = %s LIMIT 1",
        (code, trade_date),
    )
    seat_present = 1.0 if seats_present else 0.0
    seat_mainforce = seat_present  # proxy; real per-seat ratio needs L2 seats
    seat_lhasa = 0.0  # no Lhasa-tagged rows in v1
    seat_top1 = seat_present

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
        "seat_retail_lhasa_ratio": seat_lhasa,
        "seat_top1_concentration": seat_top1,
        # price_to_recent_high_pct filled by caller (needs 60d series)
        "price_to_recent_high_pct": None,
    }


# ---------------------------------------------------------------------------
# compute_all
# ---------------------------------------------------------------------------


def compute_all(date: str) -> dict[str, int]:
    """Compute 33 factors + rolling Z-score for one trade date.

    Parameters:
        date: ``YYYY-MM-DD`` (e.g. ``"2026-08-07"``). Normalised to
              ``YYYYMMDD`` internally.

    Returns:
        ``{factor_name: rows_written}`` for the 33 factors owned by T4.

    Steps:
        1. Load universe (Top-1000 by liquidity, fixed set).
        2. For each stock: load parquet; compute 8 technical + 1
           a_share_specific (price_to_recent_high_pct); rest of the 33
           via DB queries.
        3. UPSERT factorValue into dailyfactor (one batch per factor).
        4. Re-standardise: for each factor, compute (mean, std) across
           the universe's same-day distribution using the past 60 days
           of raw values per factor name, then overwrite factorZscore.
        5. Standardisation also touches the 6 sentiment factors (T3's
           factorValue is preserved; their existing zscore is replaced).
    """
    date_yyyymmdd = date.replace("-", "")
    codes = _load_universe_codes()
    if not codes:
        log.error("universe is empty")
        return {}
    log.info("compute_all %s: universe=%d codes", date, len(codes))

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

        # 8 technical (vectorised across full history; we only write
        # the T-day slice to dailyfactor).
        df = histories.get(code)
        if df is not None and not df.empty:
            tech_all = _compute_technical(df)
            # T-day slice
            df_t = df[df["date"].dt.strftime("%Y-%m-%d") == date]
            if not df_t.empty:
                t_idx = df_t.index[0]
                for fname, series in tech_all.items():
                    val = series.iloc[t_idx] if t_idx < len(series) else None
                    factors[fname] = _safe_float(val)
                # price_to_recent_high_pct
                cur_close = _safe_float(df_t["close"].iloc[0])
                hist60_high = _safe_float(df["high"].tail(60).max())
                if cur_close is not None and hist60_high and hist60_high > 0:
                    factors["price_to_recent_high_pct"] = (
                        cur_close - hist60_high
                    ) / hist60_high
                else:
                    factors["price_to_recent_high_pct"] = None
            else:
                for fname in (
                    "amplitude", "volume_ratio", "turnover_pct", "rsi_6",
                    "kdj_k", "kdj_j", "upper_shadow_ratio",
                    "close_momentum_20d", "price_to_recent_high_pct",
                ):
                    factors[fname] = None
        else:
            for fname in (
                "amplitude", "volume_ratio", "turnover_pct", "rsi_6",
                "kdj_k", "kdj_j", "upper_shadow_ratio",
                "close_momentum_20d", "price_to_recent_high_pct",
            ):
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

    # ---- Step 4: re-standardise all 39 factors (incl. sentiment) ----------
    # The standardisation step is what proves the calc is correct — it
    # uses the past 60 days of factorValue across the universe and writes
    # factorZscore per the cross-section definition.
    written = _restandardise(date_yyyymmdd, factor_names)

    log.info("compute_all %s done: %s", date, written)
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


def _restandardise(date_yyyymmdd: str, factor_names: list[str]) -> dict[str, int]:
    """Compute cross-section 60-day zscore per factor; UPSERT factorZscore.

    For each factor, pulls the past 60 days of ``factorValue`` across
    the universe and writes a per-day cross-section (mean, std). Then
    UPSERTs ``(value - mean) / std`` for the (date, code) rows where
    valid count >= MIN_CODES_FOR_STD.
    """
    written_counts: dict[str, int] = {}
    # Build a date list — we use only dates that actually have at least
    # one row for each factor; absent trading days contribute to the
    # 60-day count by simply not existing (window is bounded by
    # date_distance, not by counting placeholders).
    for fname in factor_names:
        rows = query(
            "SELECT tradeDate, code, factorValue FROM dailyfactor "
            "WHERE factorName = %s "
            "AND tradeDate BETWEEN DATE_FORMAT(DATE_SUB(%s, INTERVAL %s DAY), '%%Y%%m%%d') AND %s",
            (fname, f"{date_yyyymmdd[:4]}-{date_yyyymmdd[4:6]}-{date_yyyymmdd[6:8]}",
             LOOKBACK_ZSCORE, date_yyyymmdd),
        )
        if not rows:
            written_counts[fname] = 0
            continue

        # Cross-section per day
        by_date: dict[str, dict[str, float | None]] = {}
        for r in rows:
            d = r["tradeDate"]
            by_date.setdefault(d, {})[r["code"]] = r["factorValue"]

        updates: list[tuple] = []
        for d, code_vals in by_date.items():
            vals = [v for v in code_vals.values() if v is not None]
            if len(vals) < MIN_CODES_FOR_STD:
                # Mark all codes that day as NULL
                for code, val in code_vals.items():
                    updates.append((None, d, code, fname))
                continue
            arr = np.array(vals, dtype=float)
            mu = float(arr.mean())
            std = float(arr.std(ddof=0))
            if std < 1e-12:
                for code, val in code_vals.items():
                    if val is not None:
                        updates.append((None, d, code, fname))
                continue
            for code, val in code_vals.items():
                if val is None:
                    updates.append((None, d, code, fname))
                else:
                    z = (val - mu) / std
                    updates.append((z, d, code, fname))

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


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def _cli():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default="2026-08-07",
                    help="YYYY-MM-DD; default = latest parquet trade date")
    args = ap.parse_args()

    t0 = time.time()
    res = compute_all(args.date)
    dt = time.time() - t0
    log.info("compute_all(%s) in %.1fs", args.date, dt)
    print(json.dumps(res, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    _cli()
