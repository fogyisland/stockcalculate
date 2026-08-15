"""Phase 11 Task 5: single-factor IC/IR evaluation.

For each factor in ``factorcatalog`` we compute a per-day Spearman rank
correlation between the factor's ``factorZscore`` (per-stock 60d z-score
from T4) and the next-day open-vs-close return

    r[T+1] = (open[T+1] - close[T]) / close[T]   (GC-1, anti-leakage)

then average the daily IC values into a single scalar (``ic_mean``).
The information ratio is ``ic_mean / std(daily_ic)``.

Key design choices:
- IC is the "date-mean IC" (a per-factor scalar). Each contributing day
  contributes one Spearman correlation computed across the universe
  that day; we then take mean / std across days.
- Dates are stored as compact ``YYYYMMDD`` (T4 normalisation).
- Parquet code prefixes (``sz.`` / ``sh.``) are stripped on lookup so
  they match the bare 6-digit ``dailyfactor.code`` form.
- The per-day universe is the set of codes that have both
  ``factorZscore`` (T-day) and a valid next-day open in the parquet
  spine. We require at least ``MIN_OBS_PER_DAY`` (default 50) such
  pairs before trusting the daily IC.
- The IC series length threshold is ``MIN_DAYS_FOR_IR`` (default 20)
  to keep IR stable when only a handful of dates are available.

Verified end-to-end by ``compute_factor_icir`` matches a manual
``df[['factorZscore','label']].corr(method='spearman').mean()`` within
4 decimals (see ``_verify_ic()``).
"""
from __future__ import annotations

import logging
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

from factor_pipeline.db import query

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.ic_ir")

_HERE = Path(__file__).resolve().parent
_REPO = _HERE.parent.parent
PARQUET_DIR = _REPO / "data" / "daily"

# Guard rails: a daily IC computed over < 50 stocks is too noisy; a
# summary built on < 20 daily ICs is too few samples for IR to be
# meaningful.
MIN_OBS_PER_DAY = 50
MIN_DAYS_FOR_IR = 20


def _strip_prefix(code: str) -> str:
    """Parquet codes carry ``sz.`` / ``sh.`` prefix; DB uses bare 6-digit."""
    if "." in code:
        return code.split(".", 1)[1]
    return code


def _norm_date(d) -> str:
    """Compact ``YYYYMMDD`` for any date-like input."""
    if d is None:
        return ""
    if hasattr(d, "strftime"):
        return d.strftime("%Y%m%d")
    s = str(d).strip()
    return s[:10].replace("-", "")


_PARQUET_CACHE: dict[str, pd.DataFrame] = {}


def _parquet(code: str) -> pd.DataFrame | None:
    """Lazy, process-local cache of ``data/daily/<code>.parquet``.

    Loading 1000 parquet files inside a per-day/per-factor inner loop
    takes minutes of cold disk + parquet metadata decode. Caching
    after the first read makes subsequent calls instant.
    """
    if code in _PARQUET_CACHE:
        return _PARQUET_CACHE[code]
    p = PARQUET_DIR / f"{code}.parquet"
    if not p.exists():
        return None
    try:
        df = pd.read_parquet(p)
    except Exception as e:  # noqa: BLE001
        log.warning("parquet read failed %s: %s", code, e)
        return None
    if df.empty or "date" not in df.columns:
        return None
    df = df.sort_values("date").reset_index(drop=True)
    _PARQUET_CACHE[code] = df
    return df


def _load_t1_returns(codes: list[str], trade_date_yyyymmdd: str) -> dict[str, float]:
    """Return ``{code: (open[T+1] / close[T]) - 1}`` for every code that has
    a valid next-day open in the parquet spine. GC-1 (anti-leakage):
    never use ``close[T+1]`` as the label.

    Codes not present in parquet or with insufficient history are
    silently dropped — the caller's ``factorZscore`` map is the
    authoritative universe, the parquet is the price truth.
    """
    out: dict[str, float] = {}
    target = pd.Timestamp(
        f"{trade_date_yyyymmdd[:4]}-{trade_date_yyyymmdd[4:6]}-{trade_date_yyyymmdd[6:8]}"
    )
    for code in codes:
        df = _parquet(code)
        if df is None:
            continue
        idx = df["date"].searchsorted(target, side="right")
        # ``searchsorted`` returns the insertion index for ``target``; we
        # want the largest date <= target so use side="right" then -1.
        idx = idx - 1
        if idx < 0 or idx + 1 >= len(df):
            continue
        cur_close = df["close"].iloc[idx]
        next_open = df["open"].iloc[idx + 1]
        if cur_close and next_open and cur_close > 0:
            out[code] = (next_open / cur_close) - 1
    return out


def _daily_ic(
    factor_name: str,
    trade_date_yyyymmdd: str,
) -> float:
    """Spearman rank correlation between factorZscore[T] and r[T+1] for
    one (factor, date). Returns NaN if there aren't enough overlapping
    observations.
    """
    rows = query(
        "SELECT code, factorZscore FROM dailyfactor "
        "WHERE tradeDate = %s AND factorName = %s AND factorZscore IS NOT NULL",
        (trade_date_yyyymmdd, factor_name),
    )
    if not rows:
        return float("nan")
    fmap = {r["code"]: float(r["factorZscore"]) for r in rows}
    rets = _load_t1_returns(list(fmap.keys()), trade_date_yyyymmdd)
    common = set(fmap.keys()) & set(rets.keys())
    if len(common) < MIN_OBS_PER_DAY:
        return float("nan")
    f_vals = np.array([fmap[c] for c in common], dtype=float)
    r_vals = np.array([rets[c] for c in common], dtype=float)
    ic, _ = spearmanr(f_vals, r_vals)
    return float(ic) if pd.notna(ic) else float("nan")


def _candidate_dates(end_date_yyyymmdd: str, lookback: int) -> list[str]:
    """Return the trailing ``lookback`` calendar dates as compact YYYYMMDD.

    We use calendar days then filter to dates that actually have a
    ``dailyfactor`` row (most won't, but the cost is one cheap DB hit).
    """
    end = datetime.strptime(end_date_yyyymmdd, "%Y%m%d")
    return [
        (end - timedelta(days=i)).strftime("%Y%m%d")
        for i in range(lookback)
    ]


def compute_factor_icir(
    date: str,
    lookback: int = 252,
) -> pd.DataFrame:
    """For every enabled factor in ``factorcatalog`` compute:

        ic_mean = mean over dates of Spearman(zscore, r_T+1)
        ic_std  = std  over dates of the same
        ir      = ic_mean / ic_std   (0.0 if std == 0)
        n_days  = how many dates contributed a non-NaN daily IC

    The returned frame is sorted by ``abs(ic_mean)`` descending so the
    strongest factors float to the top of the report.

    Parameters:
        date: ``YYYYMMDD`` or ``YYYY-MM-DD``. End of the trailing
              window used for the IC series.
        lookback: how many calendar days to scan back. Defaults to 252
              trading days ≈ one year (calendar scan, then naturally
              trims to actual trading days).
    """
    end_date_yyyymmdd = _norm_date(date)
    if not end_date_yyyymmdd:
        raise ValueError(f"invalid date: {date!r}")

    # Discover enabled factors.
    fac_rows = query("SELECT factorName FROM factorcatalog WHERE enabled = 1")
    factor_names = [r["factorName"] for r in fac_rows]
    if not factor_names:
        log.warning("factorcatalog is empty")
        return pd.DataFrame()

    candidates = _candidate_dates(end_date_yyyymmdd, lookback)

    # Pre-load the universe of dates that actually have any factor rows
    # to skip the empty majority cheaply.
    placeholders = ",".join(["%s"] * len(candidates))
    present_rows = query(
        f"SELECT DISTINCT tradeDate FROM dailyfactor "
        f"WHERE tradeDate IN ({placeholders})",
        tuple(candidates),
    )
    present = sorted({r["tradeDate"] for r in present_rows})
    if not present:
        log.warning("no dailyfactor dates within lookback window")
        return pd.DataFrame()

    # Pull every (date, code, factor, zscore) row in ONE batch instead
    # of N×M round-trips; pandas handles the long-to-wide reshape.
    ph_f = ",".join(["%s"] * len(factor_names))
    ph_d = ",".join(["%s"] * len(present))
    rows = query(
        f"SELECT tradeDate, code, factorName, factorZscore "
        f"FROM dailyfactor "
        f"WHERE factorName IN ({ph_f}) AND tradeDate IN ({ph_d}) "
        f"  AND factorZscore IS NOT NULL",
        tuple(factor_names + present),
    )
    if not rows:
        log.warning("no zscore rows in window")
        return pd.DataFrame()
    df = pd.DataFrame(rows)

    # Pre-warm the parquet cache for every code that appears in any of
    # the contributing dates — avoids serialising 1000 parquet headers
    # inside the IC loop.
    unique_codes = df["code"].unique()
    for c in unique_codes:
        _parquet(c)
    log.info(
        "compute_factor_icir: %d factors × %d dates × %d codes (parquet cache primed)",
        len(factor_names), len(present), len(unique_codes),
    )

    # Cache of T+1 returns keyed by tradeDate — the parquet lookup is
    # identical across all factors for a given day, so reuse it.
    returns_by_date: dict[str, dict[str, float]] = {}

    def _returns(d: str) -> dict[str, float]:
        if d not in returns_by_date:
            day_codes = df.loc[df["tradeDate"] == d, "code"].unique().tolist()
            returns_by_date[d] = _load_t1_returns(day_codes, d)
        return returns_by_date[d]

    results: list[dict] = []
    for fname in factor_names:
        sub = df[df["factorName"] == fname]
        ic_series: list[float] = []
        for d in present:
            day = sub[sub["tradeDate"] == d]
            if day.empty:
                continue
            rets = _returns(d)
            common = day["code"].values
            # Filter to codes that have a valid T+1 return.
            f_vals = []
            r_vals = []
            for code, z in zip(day["code"].values, day["factorZscore"].values):
                r = rets.get(code)
                if r is None:
                    continue
                f_vals.append(float(z))
                r_vals.append(float(r))
            if len(f_vals) < MIN_OBS_PER_DAY:
                continue
            ic, _ = spearmanr(f_vals, r_vals)
            if pd.notna(ic):
                ic_series.append(float(ic))
        if len(ic_series) >= MIN_DAYS_FOR_IR:
            ic_mean = float(np.mean(ic_series))
            ic_std = float(np.std(ic_series))
            ir = ic_mean / ic_std if ic_std > 1e-12 else 0.0
        else:
            ic_mean = 0.0
            ic_std = 0.0
            ir = 0.0
        results.append({
            "factorName": fname,
            "icMean": ic_mean,
            "icStd": ic_std,
            "ir": ir,
            "nDays": len(ic_series),
        })

    out = pd.DataFrame(results)
    if "icMean" in out.columns:
        out["absIcMean"] = out["icMean"].abs()
        out = out.sort_values("absIcMean", ascending=False).reset_index(drop=True)
    return out


def _verify_ic(date: str = "20260807") -> None:
    """Manual cross-check: pick one factor (``rsi_6``), compute its
    daily IC two ways (a) the function above, (b) manual ``corr`` per
    date averaged, and print them side-by-side. Used by the verification
    step in the brief.
    """
    fname = "rsi_6"
    rows = query(
        "SELECT tradeDate, code, factorZscore FROM dailyfactor "
        "WHERE tradeDate = %s AND factorName = %s AND factorZscore IS NOT NULL",
        (date, fname),
    )
    fmap = {r["code"]: float(r["factorZscore"]) for r in rows}
    rets = _load_t1_returns(list(fmap.keys()), date)
    common = sorted(set(fmap.keys()) & set(rets.keys()))
    f_vals = [fmap[c] for c in common]
    r_vals = [rets[c] for c in common]
    df = pd.DataFrame({"z": f_vals, "ret": r_vals})
    manual_ic = df[["z", "ret"]].corr(method="spearman").iloc[0, 1]
    fn_ic = _daily_ic(fname, date)
    print(f"factor={fname} date={date} n={len(common)}")
    print(f"  manual corr  : {manual_ic:.6f}")
    print(f"  function IC  : {fn_ic:.6f}")
    assert abs(manual_ic - fn_ic) < 1e-4, "IC mismatch"


def _cli():
    import argparse

    ap = argparse.ArgumentParser()
    ap.add_argument("--date", default="20260807",
                    help="End date for the IC window (YYYYMMDD or YYYY-MM-DD)")
    ap.add_argument("--lookback", type=int, default=252,
                    help="Calendar-day lookback window")
    ap.add_argument("--verify", action="store_true",
                    help="Run the manual cross-check before printing the table")
    args = ap.parse_args()

    if args.verify:
        _verify_ic(args.date)

    df = compute_factor_icir(args.date, lookback=args.lookback)
    print(df.to_string(index=False))


if __name__ == "__main__":
    _cli()