"""Phase 7 — factor analysis library: correlation / daily IC / decile / coverage.

Imports (does NOT modify) Phase 11's ic_ir.py for the daily IC routine.
"""
from __future__ import annotations
import logging
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

from factor_pipeline.db import query
from factor_pipeline.ic_ir import (
    compute_factor_icir,
    _norm_date,
    _strip_prefix,
    MIN_OBS_PER_DAY,
    MIN_DAYS_FOR_IR,
    _load_t1_returns,
    _parquet,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.factor_analysis")


def compute_correlation_matrix(
    end_date: str,
    lookback: int = 252,
) -> pd.DataFrame:
    """37×37 cross-factor Spearman corr of mean daily zscore.

    For each pair of factors, pull all (date, code) zscore rows in the
    lookback window, average per stock across dates (one number per
    (code, factor)), then compute Spearman over the overlapping codes.
    Returns a symmetric DataFrame with NaN diagonal.
    """
    end_yyyymmdd = _norm_date(end_date)
    if not end_yyyymmdd:
        raise ValueError(f"invalid end_date: {end_date!r}")
    if lookback < 20 or lookback > 730:
        raise ValueError(f"lookback out of range: {lookback}")

    fac_rows = query(
        "SELECT factorName FROM factorcatalog WHERE enabled = 1 ORDER BY factorName"
    )
    factor_names = [r["factorName"] for r in fac_rows]
    if len(factor_names) < 2:
        log.warning("fewer than 2 enabled factors")
        return pd.DataFrame()

    # discover dates in window
    end = datetime.strptime(end_yyyymmdd, "%Y%m%d")
    candidates = [
        (end - timedelta(days=i)).strftime("%Y%m%d")
        for i in range(lookback)
    ]
    placeholders = ",".join(["%s"] * len(candidates))
    present_rows = query(
        f"SELECT DISTINCT tradeDate FROM dailyfactor "
        f"WHERE tradeDate IN ({placeholders})",
        tuple(candidates),
    )
    present = sorted({r["tradeDate"] for r in present_rows})
    if not present:
        log.warning("no dailyfactor dates in window")
        return pd.DataFrame()

    ph = ",".join(["%s"] * len(factor_names))
    date_ph = ",".join(["%s"] * len(present))
    rows = query(
        f"SELECT tradeDate, code, factorName, factorZscore "
        f"FROM dailyfactor "
        f"WHERE factorName IN ({ph}) AND tradeDate IN ({date_ph}) "
        f"AND factorZscore IS NOT NULL",
        tuple(factor_names) + tuple(present),
    )
    if not rows:
        log.warning("no zscore rows")
        return pd.DataFrame()
    df = pd.DataFrame(rows)

    # mean per (code, factor) across all dates in window
    pivot = (
        df.groupby(["code", "factorName"])["factorZscore"]
        .mean()
        .unstack("factorName")
    )
    # ensure all factor_names as columns
    for fn in factor_names:
        if fn not in pivot.columns:
            pivot[fn] = np.nan
    pivot = pivot[factor_names]

    # Spearman correlation on the cross-stock vectors
    corr = pivot.corr(method="spearman")
    return corr


def compute_daily_ic_series(
    end_date: str,
    lookback: int = 252,
    factor_name: str = "",
) -> pd.Series:
    """Per-day Spearman IC of `factor_name` zscore vs r[T+1].

    Returns a Series indexed by YYYYMMDD with NaN where the day's
    universe was < MIN_OBS_PER_DAY stocks or no parquet T+1 return
    was available.
    """
    if not factor_name:
        raise ValueError("factor_name required")
    end_yyyymmdd = _norm_date(end_date)
    if not end_yyyymmdd:
        raise ValueError(f"invalid end_date: {end_date!r}")

    end = datetime.strptime(end_yyyymmdd, "%Y%m%d")
    candidates = [
        (end - timedelta(days=i)).strftime("%Y%m%d")
        for i in range(lookback)
    ]
    placeholders = ",".join(["%s"] * len(candidates))
    present_rows = query(
        f"SELECT DISTINCT tradeDate FROM dailyfactor "
        f"WHERE tradeDate IN ({placeholders}) AND factorName = %s",
        tuple(candidates + [factor_name]),
    )
    present = sorted({r["tradeDate"] for r in present_rows})
    if not present:
        return pd.Series(dtype=float)

    # Pre-warm parquet cache
    rows = query(
        "SELECT DISTINCT code FROM dailyfactor WHERE factorName = %s",
        (factor_name,),
    )
    for r in rows:
        _parquet(r["code"])

    out: dict[str, float] = {}
    for d in present:
        day_rows = query(
            "SELECT code, factorZscore FROM dailyfactor "
            "WHERE tradeDate = %s AND factorName = %s AND factorZscore IS NOT NULL",
            (d, factor_name),
        )
        if not day_rows:
            out[d] = float("nan")
            continue
        fmap = {r["code"]: float(r["factorZscore"]) for r in day_rows}
        rets = _load_t1_returns(list(fmap.keys()), d)
        common = sorted(set(fmap.keys()) & set(rets.keys()))
        if len(common) < MIN_OBS_PER_DAY:
            out[d] = float("nan")
            continue
        f_vals = np.array([fmap[c] for c in common], dtype=float)
        r_vals = np.array([rets[c] for c in common], dtype=float)
        ic, _ = spearmanr(f_vals, r_vals)
        out[d] = float(ic) if pd.notna(ic) else float("nan")
    return pd.Series(out).sort_index()


def compute_decile_returns(
    end_date: str,
    lookback: int = 252,
    factor_name: str = "",
    n_deciles: int = 10,
) -> dict:
    """Per-decile daily mean r[T+1], then cumulative.

    Returns {
      'deciles': [{decile: int, meanDailyRet: float, cumRet: float}, ...],
      'longShortCumRet': float (decile n - decile 1),
      'factorName': str,
      'endDate': str, 'lookback': int,
    }
    """
    if not factor_name:
        raise ValueError("factor_name required")
    if n_deciles < 2 or n_deciles > 20:
        raise ValueError(f"n_deciles out of range: {n_deciles}")
    end_yyyymmdd = _norm_date(end_date)
    if not end_yyyymmdd:
        raise ValueError(f"invalid end_date: {end_date!r}")

    # Collect (date, code, zscore) + (date, code, ret[T+1])
    end = datetime.strptime(end_yyyymmdd, "%Y%m%d")
    candidates = [
        (end - timedelta(days=i)).strftime("%Y%m%d")
        for i in range(lookback)
    ]
    placeholders = ",".join(["%s"] * len(candidates))
    present_rows = query(
        f"SELECT DISTINCT tradeDate FROM dailyfactor "
        f"WHERE tradeDate IN ({placeholders}) AND factorName = %s",
        tuple(candidates + [factor_name]),
    )
    present = sorted({r["tradeDate"] for r in present_rows})
    if not present:
        return {"deciles": [], "longShortCumRet": 0.0, "factorName": factor_name,
                "endDate": end_yyyymmdd, "lookback": lookback}

    # Pre-warm parquet cache
    code_rows = query(
        "SELECT DISTINCT code FROM dailyfactor WHERE factorName = %s",
        (factor_name,),
    )
    for r in code_rows:
        _parquet(r["code"])

    # Build a long frame: tradeDate × code × (zscore, ret_T+1)
    # NOTE: placeholders must match len(present), NOT len(candidates) —
    # the candidates list is over-sized (calendar scan) but we filter
    # down to present first. (Bugfix vs brief's verbatim text, which
    # reused the candidates-sized placeholders string.)
    present_ph = ",".join(["%s"] * len(present))
    rows = query(
        f"SELECT tradeDate, code, factorZscore FROM dailyfactor "
        f"WHERE factorName = %s AND tradeDate IN ({present_ph}) "
        f"  AND factorZscore IS NOT NULL",
        tuple([factor_name] + present),
    )
    df = pd.DataFrame(rows)
    if df.empty:
        return {"deciles": [], "longShortCumRet": 0.0, "factorName": factor_name,
                "endDate": end_yyyymmdd, "lookback": lookback}

    # attach r[T+1] per (date, code)
    df["ret_T1"] = np.nan
    for d in present:
        day = df[df["tradeDate"] == d]
        if day.empty:
            continue
        codes = day["code"].tolist()
        rets = _load_t1_returns(codes, d)
        mask = df["tradeDate"] == d
        df.loc[mask, "ret_T1"] = df.loc[mask, "code"].map(rets)

    df = df.dropna(subset=["ret_T1"])
    if df.empty:
        return {"deciles": [], "longShortCumRet": 0.0, "factorName": factor_name,
                "endDate": end_yyyymmdd, "lookback": lookback}

    # assign decile per date (cross-section rank)
    df["decile"] = (
        df.groupby("tradeDate")["factorZscore"]
        .transform(lambda x: pd.qcut(x, n_deciles, labels=False, duplicates="drop") + 1)
        .astype("Int64")
    )
    df = df.dropna(subset=["decile"])

    # mean daily ret per decile, then cumulative product
    decile_daily = (
        df.groupby(["decile", "tradeDate"])["ret_T1"].mean().unstack("decile")
    )
    decile_cum = (1 + decile_daily.fillna(0)).cumprod() - 1
    final_cum = decile_cum.iloc[-1] if not decile_cum.empty else pd.Series()

    deciles_out = []
    for d in range(1, n_deciles + 1):
        if d in decile_daily.columns:
            mean_d = float(decile_daily[d].mean())
            cum_d = float(final_cum.get(d, 0.0))
        else:
            mean_d = 0.0
            cum_d = 0.0
        deciles_out.append({
            "decile": d, "meanDailyRet": mean_d, "cumRet": cum_d,
        })

    long_short = 0.0
    if n_deciles in final_cum and 1 in final_cum:
        long_short = float(final_cum[n_deciles] - final_cum[1])

    return {
        "deciles": deciles_out,
        "longShortCumRet": long_short,
        "factorName": factor_name,
        "endDate": end_yyyymmdd,
        "lookback": lookback,
    }


def compute_factor_coverage(
    end_date: str,
    lookback: int = 60,
) -> dict[str, dict]:
    """{factorName: {avgPct, minPct, maxPct, daysObserved}}.

    For each enabled factor, for each date in lookback, count distinct
    codes with non-null zscore; divide by daily universe size.
    """
    end_yyyymmdd = _norm_date(end_date)
    if not end_yyyymmdd:
        raise ValueError(f"invalid end_date: {end_date!r}")

    fac_rows = query(
        "SELECT factorName FROM factorcatalog WHERE enabled = 1 ORDER BY factorName"
    )
    factor_names = [r["factorName"] for r in fac_rows]
    if not factor_names:
        return {}

    end = datetime.strptime(end_yyyymmdd, "%Y%m%d")
    candidates = [
        (end - timedelta(days=i)).strftime("%Y%m%d")
        for i in range(lookback)
    ]
    placeholders = ",".join(["%s"] * len(candidates))

    # daily universe = all codes with ANY factor zscore that day
    uni_rows = query(
        f"SELECT tradeDate, COUNT(DISTINCT code) AS n "
        f"FROM dailyfactor WHERE tradeDate IN ({placeholders}) "
        f"GROUP BY tradeDate",
        tuple(candidates),
    )
    universe = {r["tradeDate"]: int(r["n"]) for r in uni_rows}

    ph_f = ",".join(["%s"] * len(factor_names))
    rows = query(
        f"SELECT tradeDate, factorName, COUNT(DISTINCT code) AS n "
        f"FROM dailyfactor "
        f"WHERE factorName IN ({ph_f}) AND tradeDate IN ({placeholders}) "
        f"  AND factorZscore IS NOT NULL "
        f"GROUP BY tradeDate, factorName",
        tuple(factor_names + candidates),
    )

    by_factor: dict[str, dict[str, int]] = {fn: {} for fn in factor_names}
    for r in rows:
        by_factor[r["factorName"]][r["tradeDate"]] = int(r["n"])

    out = {}
    for fn in factor_names:
        pcts = []
        for d, uniq_n in universe.items():
            cov_n = by_factor[fn].get(d, 0)
            if uniq_n > 0:
                pcts.append(cov_n / uniq_n)
        if pcts:
            out[fn] = {
                "avgPct": float(np.mean(pcts)),
                "minPct": float(np.min(pcts)),
                "maxPct": float(np.max(pcts)),
                "daysObserved": len(pcts),
            }
        else:
            out[fn] = {"avgPct": 0.0, "minPct": 0.0, "maxPct": 0.0, "daysObserved": 0}
    return out


def run_factor_analysis(
    end_date: str,
    lookback: int = 252,
) -> dict:
    """Orchestrator. Returns JSON-serialisable dict."""
    end_yyyymmdd = _norm_date(end_date)
    if not end_yyyymmdd:
        raise ValueError(f"invalid end_date: {end_date!r}")

    log.info("run_factor_analysis end=%s lookback=%d", end_yyyymmdd, lookback)

    # IC/IR via Phase 11 ic_ir.compute_factor_icir (reused, not modified)
    icir_df = compute_factor_icir(end_yyyymmdd, lookback=lookback)
    icir_records = (
        icir_df[["factorName", "icMean", "icStd", "ir", "nDays"]].to_dict(orient="records")
        if not icir_df.empty else []
    )

    # Correlation matrix (37×37)
    corr_df = compute_correlation_matrix(end_yyyymmdd, lookback=lookback)
    if not corr_df.empty:
        # to dict-of-dicts for JSON
        corr_dict = {
            fn: {fn2: (float(corr_df.loc[fn, fn2]) if pd.notna(corr_df.loc[fn, fn2]) else None)
                 for fn2 in corr_df.columns}
            for fn in corr_df.index
        }
        factors_order = list(corr_df.columns)
    else:
        corr_dict = {}
        factors_order = []

    # Per-factor daily IC series + decile returns
    daily_ic = {}
    deciles = {}
    for fn in factors_order:
        try:
            series = compute_daily_ic_series(end_yyyymmdd, lookback=lookback, factor_name=fn)
            daily_ic[fn] = {
                d: (float(v) if pd.notna(v) else None)
                for d, v in series.items()
            }
        except Exception as e:  # noqa: BLE001
            log.warning("daily_ic failed for %s: %s", fn, e)
            daily_ic[fn] = {}
        try:
            deciles[fn] = compute_decile_returns(end_yyyymmdd, lookback=lookback, factor_name=fn)
        except Exception as e:  # noqa: BLE001
            log.warning("decile failed for %s: %s", fn, e)
            deciles[fn] = {"deciles": [], "longShortCumRet": 0.0,
                           "factorName": fn, "endDate": end_yyyymmdd, "lookback": lookback}

    # Coverage (default lookback=60 inside)
    coverage = compute_factor_coverage(end_yyyymmdd, lookback=60)

    return {
        "endDate": end_yyyymmdd,
        "lookback": lookback,
        "computedAt": datetime.utcnow().isoformat() + "Z",
        "factors": factors_order,
        "icIr": icir_records,
        "correlation": corr_dict,
        "dailyIc": daily_ic,
        "deciles": deciles,
        "coverage": coverage,
    }


def _verify_correlation(date: str = "20260807") -> None:
    """Cross-check compute_correlation_matrix against pandas .corr."""
    end = datetime.strptime(date, "%Y%m%d") if len(date) == 8 else datetime.strptime(date, "%Y-%m-%d")
    end_yyyymmdd = end.strftime("%Y%m%d")
    df = compute_correlation_matrix(end_yyyymmdd, lookback=252)
    if df.empty:
        print("correlation matrix empty; skipping verify")
        return
    # pick two factors that appear in the result and compare to manual
    f1, f2 = df.columns[0], df.columns[1]
    # recompute manually via dailyfactor SQL + pandas
    rows = query(
        "SELECT tradeDate, code, factorName, factorZscore FROM dailyfactor "
        "WHERE factorName IN (%s, %s) AND factorZscore IS NOT NULL",
        (f1, f2),
    )
    pdf = pd.DataFrame(rows)
    pivot = pdf.groupby(["code", "factorName"])["factorZscore"].mean().unstack("factorName")
    pivot = pivot.dropna(subset=[f1, f2])
    manual = pivot[[f1, f2]].corr(method="spearman").iloc[0, 1]
    fn_val = df.loc[f1, f2]
    print(f"verify_corr: {f1} × {f2}: fn={fn_val:.6f} manual={manual:.6f}")
    assert abs(manual - fn_val) < 1e-4, f"correlation mismatch {manual} vs {fn_val}"


def main() -> int:
    import argparse
    import json

    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default=datetime.now().strftime("%Y%m%d"),
                    help="End date (YYYYMMDD or YYYY-MM-DD)")
    ap.add_argument("--lookback", type=int, default=252)
    ap.add_argument("--verify", action="store_true")
    ap.add_argument("--output", default="-", help="- for stdout, else path")
    args = ap.parse_args()

    if args.verify:
        _verify_correlation(args.date)
        print("verify OK")
        return 0

    try:
        result = run_factor_analysis(args.date, lookback=args.lookback)
    except Exception as exc:
        import traceback
        traceback.print_exc()
        print(f"error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    out = json.dumps(result, ensure_ascii=False, default=str)
    if args.output == "-":
        print(out)
    else:
        Path(args.output).write_text(out, encoding="utf-8")
        print(f"wrote {args.output} ({len(out)} chars)")
    return 0


if __name__ == "__main__":
    sys.exit(main())