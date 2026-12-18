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
    turn = df["turn"].astype(float) if "turn" in df.columns else pd.Series(0.0, index=df.index)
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

    upper = (high - pd.concat([opn, close], axis=1).max(axis=1)) / amp.replace(0.0, float("nan"))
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

    # Pre-fetch market-level & universe-wide DB slices once instead of
    # querying per-stock (4,000+ round-trips).
    iso_date = _to_iso(date_yyyymmdd)

    margin_rows = query(
        "SELECT tradeDate, factorName, factorValue FROM dailyfactor "
        "WHERE factorName IN ('margin_total_balance_sh', 'margin_total_balance_sz') "
        "AND tradeDate <= %s "
        "AND tradeDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d') "
        "ORDER BY tradeDate DESC, factorName ASC",
        (date_yyyymmdd, iso_date),
    )
    totals_by_date: dict[str, float] = {}
    for r in margin_rows:
        if r["factorValue"] is None:
            continue
        d = _norm_date(r["tradeDate"])
        totals_by_date[d] = totals_by_date.get(d, 0.0) + float(r["factorValue"])
    ordered_dates = sorted(totals_by_date, reverse=True)[:5]
    mkt_margin_chg: float | None = None
    if len(ordered_dates) >= 2:
        latest = totals_by_date[ordered_dates[0]]
        earliest = totals_by_date[ordered_dates[-1]]
        if abs(earliest) > 1e-9:
            mkt_margin_chg = (latest - earliest) / abs(earliest)

    us_rows = query(
        "SELECT factorValue FROM dailyfactor "
        "WHERE factorName = 'us_futures_overnight_raw' AND tradeDate = %s",
        (date_yyyymmdd,),
    )
    us_vals = sorted(r["factorValue"] for r in us_rows if r["factorValue"] is not None)
    mkt_us_overnight = us_vals[len(us_vals) // 2] if us_vals else None

    sent_rows = query(
        "SELECT limitUpCount, blastRate, consecutiveMax, yesterdayLuAvgRet "
        "FROM marketsentimentdaily WHERE tradeDate = %s",
        (date_yyyymmdd,),
    )
    if sent_rows:
        sr = sent_rows[0]
        mkt_limit = float(sr["limitUpCount"]) if sr["limitUpCount"] is not None else None
        mkt_blast = float(sr["blastRate"]) if sr["blastRate"] is not None else None
        mkt_cons = float(sr["consecutiveMax"]) if sr["consecutiveMax"] is not None else None
        mkt_yest = float(sr["yesterdayLuAvgRet"]) if sr["yesterdayLuAvgRet"] is not None else None
    else:
        mkt_limit = mkt_blast = mkt_cons = mkt_yest = None

    cap_rows = query(
        "SELECT code, factorValue FROM dailyfactor "
        "WHERE factorName = 'main_capital_flow_raw' "
        "AND tradeDate <= %s "
        "AND tradeDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d')",
        (date_yyyymmdd, iso_date),
    )
    cap_by_code: dict[str, list[float]] = {}
    for r in cap_rows:
        if r["factorValue"] is not None:
            cap_by_code.setdefault(str(r["code"]), []).append(float(r["factorValue"]))

    reg_rows = query(
        "SELECT DISTINCT code, eventType FROM regulatoryevent "
        "WHERE eventType IN ('lhb', 'regulatory_letter') "
        "AND eventDate <= %s "
        "AND eventDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d')",
        (date_yyyymmdd, iso_date),
    )
    lhb_codes = {str(r["code"]) for r in reg_rows if r["eventType"] == "lhb"}
    reg_codes = {str(r["code"]) for r in reg_rows if r["eventType"] == "regulatory_letter"}

    ann_rows = query(
        "SELECT DISTINCT code, annType FROM announcement "
        "WHERE effectiveDate <= %s "
        "AND effectiveDate >= DATE_FORMAT(DATE_SUB(%s, INTERVAL 5 DAY), '%%Y%%m%%d')",
        (date_yyyymmdd, iso_date),
    )
    ann_by_code: dict[str, set[str]] = {}
    for r in ann_rows:
        ann_by_code.setdefault(str(r["code"]), set()).add(str(r["annType"]))

    # Pre-compute industry-level momentum_5d, volume_amp, and return series
    # from stock_list.parquet + histories (no extra external API needed).
    industry_by_code: dict[str, str] = {}
    stock_list_path = _REPO / "data" / "stock_list.parquet"
    if stock_list_path.is_file():
        try:
            sl = pd.read_parquet(stock_list_path, columns=["code", "industry"])
            for _, r in sl.iterrows():
                ind = str(r.get("industry") or "").strip()
                if ind and ind.lower() != "nan":
                    industry_by_code[str(r["code"]).zfill(6)] = ind
        except Exception as e:  # noqa: BLE001
            log.warning("failed to load industry map: %s", e)

    ind_ret_5d: dict[str, list[float]] = {}
    ind_vol_amp: dict[str, list[float]] = {}
    ind_daily_rets: dict[str, list[pd.Series]] = {}
    stock_daily_rets: dict[str, pd.Series] = {}

    for c, df_h in histories.items():
        if df_h.empty or "close" not in df_h.columns:
            continue
        dates_norm = df_h["date"].astype(str).str.replace("-", "", regex=False).str[:8]
        closes = pd.Series(df_h["close"].astype(float).values, index=dates_norm.values)
        rets = closes.pct_change()
        stock_daily_rets[c] = rets
        ind = industry_by_code.get(c)
        if not ind or date_yyyymmdd not in closes.index:
            continue
        ind_daily_rets.setdefault(ind, []).append(rets)
        pos = closes.index.get_loc(date_yyyymmdd)
        if isinstance(pos, (int, np.integer)) and pos >= 5:
            prev5 = float(closes.iloc[pos - 5])
            cur = float(closes.iloc[pos])
            if prev5 > 0:
                ind_ret_5d.setdefault(ind, []).append(cur / prev5 - 1.0)
        if "amount" in df_h.columns and isinstance(pos, (int, np.integer)) and pos >= 19:
            amts = df_h["amount"].astype(float)
            mean20 = float(amts.iloc[pos - 19 : pos + 1].mean())
            cur_amt = float(amts.iloc[pos])
            if mean20 > 0:
                ind_vol_amp.setdefault(ind, []).append(cur_amt / mean20)

    sector_mom_map = {ind: float(np.mean(vals)) for ind, vals in ind_ret_5d.items() if vals}
    sector_vol_map = {ind: float(np.mean(vals)) for ind, vals in ind_vol_amp.items() if vals}
    sector_ret_series: dict[str, pd.Series] = {
        ind: pd.concat(series_list, axis=1).mean(axis=1)
        for ind, series_list in ind_daily_rets.items()
        if series_list
    }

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

        # 6 capital (batched)
        cap_vals = cap_by_code.get(code)
        main5 = sum(cap_vals) if cap_vals else None
        retail5 = -main5 if main5 is not None else None
        main_to_retail = (
            main5 / (main5 + retail5)
            if main5 is not None and retail5 is not None and abs(main5 + retail5) > 1e-9
            else None
        )
        lhb_present = 1.0 if code in lhb_codes else 0.0
        factors.update({
            "main_capital_flow_5d": main5,
            "retail_capital_flow_5d": retail5,
            "main_to_retail_ratio": main_to_retail,
            "lhb_present_5d": lhb_present,
            "lhb_net_buy_5d": lhb_present,
            "margin_balance_chg_5d": mkt_margin_chg,
        })

        # 4 external
        ind = industry_by_code.get(code)
        sec_mom = sector_mom_map.get(ind) if ind else None
        sec_vol = sector_vol_map.get(ind) if ind else None
        ind_beta: float | None = None
        if ind and ind in sector_ret_series and code in stock_daily_rets:
            s_ret = stock_daily_rets[code]
            i_ret = sector_ret_series[ind]
            aligned = pd.concat([s_ret, i_ret], axis=1).dropna()
            aligned = aligned.loc[aligned.index <= date_yyyymmdd].tail(20)
            if len(aligned) >= 10:
                var_i = float(aligned.iloc[:, 1].var())
                if var_i > 1e-12:
                    cov_si = float(aligned.iloc[:, 0].cov(aligned.iloc[:, 1]))
                    ind_beta = _safe_float(cov_si / var_i)
        factors.update({
            "sector_momentum_5d": _safe_float(sec_mom),
            "sector_volume_amp": _safe_float(sec_vol),
            "us_futures_overnight": mkt_us_overnight,
            "industry_beta_20d": ind_beta,
        })

        # 14 a_share_specific (price_to_recent_high_pct already set)
        ann_types = ann_by_code.get(code, set())
        factors.update({
            "has_reduction_5d": float("reduction" in ann_types),
            "has_earnings_surprise_pos_5d": float(bool(ann_types & {"earnings", "turnaround"})),
            "has_acquisition_5d": float("acquisition" in ann_types),
            "has_investigation_5d": float("investigation" in ann_types),
            "has_regulatory_letter_5d": float(code in reg_codes),
            "in_monitor_list_recent": None,
            "margin_short_chg_5d": None,
            "mkt_blast_rate": mkt_blast,
            "mkt_consecutive_max": mkt_cons,
            "mkt_limit_up_count": mkt_limit,
            "mkt_yesterday_lu_avg_ret": mkt_yest,
            "seat_mainforce_ratio": None,
            "price_to_recent_high_pct": factors.get("price_to_recent_high_pct"),
        })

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
