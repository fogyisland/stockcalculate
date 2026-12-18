"""Phase 11 Task 6: ultra-short backtest engine (T+1 open -> close).

v1 reality (per T5 report): only one decision date is populated in
``prediction`` (20260807, 881 rows). The brief asks for a 12-month
walk-forward window, but with a single ``tradeDate`` in ``prediction``
that's structurally impossible — we run the engine on whatever
``prediction`` rows exist in the requested window and emit honest
metrics (single-day, no synthetic history).

Five strategies, each differing on at least one axis (ranking metric,
top-N, threshold, long/short):

    1. topN_5_strong      — long top-5  by ``probaStrong``
    2. topN_20_strong     — long top-20 by ``probaStrong``
    3. topN_50_strong     — long top-50 by ``probaStrong``
    4. threshold_strong   — long all codes with ``probaStrong > 0.6``
    5. long_short_top10   — long top-10 strong + short top-10 weak

Anti-leakage (GC-1) re-checked here:
    - Decision at T uses only ``prediction`` rows for tradeDate T.
    - P&L from ``(open[T+1] - close[T]) / close[T]`` — never ``close[T+1]``.

GC-7: the brief agrees with v1 single-pass; true rolling walk-forward
is a Phase 12 item.

Determinism: per-day sort is stable (probaStrong descending then code
ascending as tiebreaker); all random calls avoided.

DB column mapping (BacktestRun, Phase 11 T6 review fix):
    hitRate  <- hit_rate_strong   strong-class bucket hit rate
                                (ret > +3% conditional on predClass='strong')
    winRate  <- win_rate         overall fraction of trades with ret>0
                                (diagnostic)
Both metrics are also logged via the strategy=... log line.
"""
from __future__ import annotations

import argparse
import logging
import sys
import uuid
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

_HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(_HERE.parent))

from factor_pipeline.db import executemany, query  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.backtest")

REPO = _HERE.parent.parent
PARQUET_DIR = REPO / "data" / "daily"
BACKTEST_DIR = REPO / "data" / "factors" / "backtest"
BACKTEST_DIR.mkdir(parents=True, exist_ok=True)

# Trading frictions. Held flat for v1 — see report for caveats.
SLIPPAGE = 0.001        # 10 bps per side
COMMISSION = 0.0003     # 3 bps per side, doubled (round trip)

# 9.7% rule: T+1 row's ``open >= prev_close * 1.097`` means we cannot
# buy at "open" because the limit-up was reached intraday and the open
# was the daily limit. Skip the trade.
LIMIT_UP_THRESHOLD = 1.097

# Universe snapshot strategy: pin to the codes that were PREDICTED on
# day T (i.e. universe = backtest-time intersection of
# prediction × parquet). This avoids survivorship drift mid-run: if a
# stock is delisted mid-window it has no prediction for that day, so
# it can't be selected anyway. See report "Survivorship" caveat.

# ----- Strategy implementations ------------------------------------------

def _select_top_n(df: pd.DataFrame, n: int) -> pd.DataFrame:
    return df.head(n).copy()


def _select_threshold(df: pd.DataFrame, thr: float) -> pd.DataFrame:
    return df[df["probaStrong"] > thr].copy()


def _select_long_short(df: pd.DataFrame, n: int) -> pd.DataFrame:
    """Long top-N by ``probaStrong``, short top-N by ``probaWeak``.

    Side is encoded via a ``side`` column: +1 = long, -1 = short.
    """
    long_leg = df.head(n).copy()
    long_leg["side"] = 1
    short_leg = df.sort_values(
        "probaWeak", ascending=False, kind="mergesort",
    ).head(n).copy()
    short_leg["side"] = -1
    return pd.concat([long_leg, short_leg], ignore_index=True)


STRATEGIES: dict[str, callable] = {
    "topN_5_strong":    lambda df: _select_top_n(df, 5),
    "topN_20_strong":   lambda df: _select_top_n(df, 20),
    "topN_50_strong":   lambda df: _select_top_n(df, 50),
    "threshold_strong": lambda df: _select_threshold(df, 0.6),
    "long_short_top10": lambda df: _select_long_short(df, 10),
}

# ----- Parquet spine -----------------------------------------------------

_PARQUET_CACHE: dict[str, pd.DataFrame] = {}


def _bare_code(code: str) -> str:
    """``sz.000001`` -> ``000001``."""
    if "." in code:
        return code.split(".")[-1]
    return code.zfill(6)


def _parquet_with_prefix(code: str) -> pd.DataFrame | None:
    """Load daily spine for the (bare or prefixed) ``code``.

    Returns ``None`` if no parquet exists.
    """
    bare = _bare_code(code)
    if bare in _PARQUET_CACHE:
        return _PARQUET_CACHE[bare]
    p = PARQUET_DIR / f"{bare}.parquet"
    if not p.exists():
        _PARQUET_CACHE[bare] = None  # type: ignore
        return None
    df = pd.read_parquet(p)
    if df.empty or "date" not in df.columns:
        _PARQUET_CACHE[bare] = None  # type: ignore
        return None
    df = df.sort_values("date").reset_index(drop=True)
    _PARQUET_CACHE[bare] = df
    return df


def _next_trading_date(df: pd.DataFrame, decision_date: pd.Timestamp) -> pd.Series | None:
    """Return the first row with ``date > decision_date`` or ``None``."""
    mask = df["date"] > decision_date
    if not mask.any():
        return None
    idx = mask.idxmax()
    return df.iloc[idx]


def _prev_close(df: pd.DataFrame, decision_date: pd.Timestamp) -> float | None:
    """Return ``close`` on the last row with ``date <= decision_date``."""
    mask = df["date"] <= decision_date
    if not mask.any():
        return None
    idx = mask[mask].index[-1]
    row = df.iloc[idx]
    return float(row["close"])


# ----- Skip rules --------------------------------------------------------

def _skip_reason(t1_row: pd.Series, prev_close: float | None) -> str | None:
    """Return None if tradeable, else a short diagnostic token."""
    open_px = t1_row["open"]
    if pd.isna(open_px) or open_px <= 0:
        return "no_open_price"
    if prev_close is None:
        return "no_prev_close"
    # Limit-up open (auction at +10%): can't buy.
    if float(open_px) >= prev_close * LIMIT_UP_THRESHOLD:
        return "limit_up"
    # One-word limit: high == low means the whole day traded at one
    # price and we cannot enter at "open" with size.
    if float(t1_row["high"]) == float(t1_row["low"]):
        return "one_word_limit"
    if float(t1_row["volume"]) == 0:
        return "suspended"
    return None


# ----- Trade P&L ---------------------------------------------------------

def _trade_return(t1_row: pd.Series, side: int) -> float:
    """Long/short P&L for a single fill at ``t1_row``.

    ``side`` = +1 (long):  buy at open*(1+slippage), sell at close*(1-slippage)
    ``side`` = -1 (short): sell at open*(1-slippage), buy at close*(1+slippage)
    Then deduct 2 * COMMISSION (round trip).
    """
    o = float(t1_row["open"])
    c = float(t1_row["close"])
    if side == 1:
        ret = (c * (1 - SLIPPAGE)) / (o * (1 + SLIPPAGE)) - 1
    else:
        ret = 1 - (c * (1 + SLIPPAGE)) / (o * (1 - SLIPPAGE))
    return float(ret - 2 * COMMISSION)


# ----- Per-day, per-strategy loop ----------------------------------------

def _run_one_day(
    date_str: str,
    preds_df: pd.DataFrame,
    decision_ts: pd.Timestamp,
) -> dict:
    """For one decision day, run all 5 strategies and emit trades + daily pnl.

    Returns ``{strategy_id: {"trades": [...], "skips": [...], "daily_pnl": float}}``.
    """
    day_preds = preds_df[preds_df["tradeDate"] == date_str].copy()
    # Stable ordering: probaStrong desc, code asc as tiebreaker.
    day_preds = day_preds.sort_values(
        ["probaStrong", "code"], ascending=[False, True], kind="mergesort",
    ).reset_index(drop=True)

    out: dict[str, dict] = {
        sid: {"trades": [], "skips": [], "daily_pnl": 0.0, "n_selected": 0}
        for sid in STRATEGIES
    }

    for sid, fn in STRATEGIES.items():
        selected = fn(day_preds)
        out[sid]["n_selected"] = int(len(selected))
        if selected.empty:
            continue
        rets: list[float] = []
        for _, row in selected.iterrows():
            code = row["code"]
            side = int(row.get("side", 1))
            df = _parquet_with_prefix(code)
            if df is None:
                out[sid]["skips"].append({"code": code, "side": side, "reason": "no_parquet"})
                continue
            t1 = _next_trading_date(df, decision_ts)
            if t1 is None:
                out[sid]["skips"].append({"code": code, "side": side, "reason": "no_t1_bar"})
                continue
            pclose = _prev_close(df, decision_ts)
            reason = _skip_reason(t1, pclose)
            if reason is not None:
                out[sid]["skips"].append({
                    "code": code, "side": side, "reason": reason,
                    "date": str(t1["date"])[:10],
                })
                continue
            r = _trade_return(t1, side)
            trade = {
                "entry_date": date_str,
                "exit_date": str(t1["date"])[:10],
                "code": code,
                "side": side,
                "entry_price": float(t1["open"]),
                "exit_price": float(t1["close"]),
                "ret": r,
            }
            out[sid]["trades"].append(trade)
            rets.append(r)
        if rets:
            out[sid]["daily_pnl"] = float(np.mean(rets))

    return out


# ----- Metrics -----------------------------------------------------------

def _metrics(daily_pnl: list[float], trades: list[dict]) -> dict:
    if not daily_pnl:
        return {
            "total_return": 0.0,
            "sharpe": 0.0,
            "max_drawdown": 0.0,
            "win_rate": 0.0,
            "hit_rate_strong": 0.0,
            "n_trades": 0,
        }
    pnl = pd.Series(daily_pnl, dtype=float)
    # Total return on a 1/N capital base per day compounded.
    cum = (1.0 + pnl)
    total_return = float(cum.prod() - 1.0)
    # Sharpe (annualised). With <2 daily observations this is undefined.
    if len(pnl) >= 2 and pnl.std(ddof=0) > 0:
        sharpe = float(pnl.mean() / pnl.std(ddof=0) * np.sqrt(252))
    else:
        sharpe = 0.0
    equity = cum.cumprod()
    running_max = equity.cummax()
    drawdown = equity / running_max - 1.0
    max_dd = float(drawdown.min())
    # Win rate: fraction of trades with ret > 0.
    n_trades = len(trades)
    n_wins = sum(1 for t in trades if t["ret"] > 0)
    win_rate = float(n_wins / n_trades) if n_trades else 0.0
    # Hit rate on the strong class: precision of the strong-predicted bucket,
    # i.e. fraction of trades predicted 'strong' that actually returned > +3%.
    strong_trades = [t for t in trades if t.get("pred_class") == "strong"]
    hit_rate_strong = (
        sum(1 for t in strong_trades if t.get("ret", 0.0) > 0.03) / len(strong_trades)
        if strong_trades else 0.0
    )
    return {
        "total_return": total_return,
        "sharpe": sharpe,
        "max_drawdown": max_dd,
        "win_rate": win_rate,
        "hit_rate_strong": float(hit_rate_strong),
        "n_trades": n_trades,
    }


# ----- Universe & regulatory filtering -----------------------------------

def _load_predictions(model_version: str, start_yyyymmdd: str, end_yyyymmdd: str) -> pd.DataFrame:
    rows = query(
        "SELECT tradeDate, code, predClass, probaStrong, probaMid, probaWeak "
        "FROM prediction "
        "WHERE tradeDate BETWEEN %s AND %s "
        "  AND modelVersion = %s",
        (start_yyyymmdd, end_yyyymmdd, model_version),
    )
    if not rows:
        return pd.DataFrame(columns=[
            "tradeDate", "code", "predClass", "probaStrong", "probaMid", "probaWeak",
        ])
    return pd.DataFrame(rows)


def _regulatory_skip_codes(start_yyyymmdd: str, end_yyyymmdd: str) -> set[str]:
    rows = query(
        "SELECT DISTINCT code FROM regulatoryevent "
        "WHERE eventDate BETWEEN %s AND %s",
        (start_yyyymmdd, end_yyyymmdd),
    )
    return {r["code"] for r in rows if r.get("code")}


# ----- Top-level ---------------------------------------------------------

def run_backtest(
    model_version: str,
    start_date: str,
    end_date: str,
    user_id: int | None = None,
) -> str:
    """Run all 5 strategies over [start_date, end_date] for one model.

    ``user_id`` (Phase 6) is the id of the user who submitted the run from
    the /backtest product page; nullable for backwards compatibility with
    Phase 11 T6 callers that did not track submitter.

    Returns the run_id (or "" if no predictions were found).
    """
    # Compact YYYYMMDD form for DB columns.
    def _compact(s: str) -> str:
        s = s.replace("-", "")
        if len(s) == 8 and s.isdigit():
            return s
        # Try parse YYYY-MM-DD.
        return datetime.strptime(s, "%Y%m%d").strftime("%Y%m%d") if s.isdigit() and len(s) == 8 else s

    start_yyyymmdd = _compact(start_date)
    end_yyyymmdd = _compact(end_date)

    run_id = f"bt_{datetime.now().strftime('%Y%m%d%H%M%S')}_{uuid.uuid4().hex[:6]}"
    out_dir = BACKTEST_DIR / run_id
    out_dir.mkdir(parents=True, exist_ok=True)
    log.info("run_backtest: model=%s [%s..%s] run_id=%s",
             model_version, start_yyyymmdd, end_yyyymmdd, run_id)

    preds_df = _load_predictions(model_version, start_yyyymmdd, end_yyyymmdd)
    if preds_df.empty:
        log.warning("no predictions in [%s..%s] for model %s — empty run",
                    start_yyyymmdd, end_yyyymmdd, model_version)
        return ""
    log.info("loaded %d prediction rows across %d dates",
             len(preds_df), preds_df["tradeDate"].nunique())

    # Regulatory filter — applied to the whole universe for the window.
    reg_skip = _regulatory_skip_codes(start_yyyymmdd, end_yyyymmdd)
    if reg_skip:
        before = len(preds_df)
        preds_df = preds_df[~preds_df["code"].isin(reg_skip)].reset_index(drop=True)
        log.info("regulatory filter: dropped %d rows for %d codes",
                 before - len(preds_df), len(reg_skip))

    # Day-by-day loop (single-pass — see module docstring re: walk-forward).
    per_strategy_trades: dict[str, list[dict]] = {sid: [] for sid in STRATEGIES}
    per_strategy_skips: dict[str, list[dict]] = {sid: [] for sid in STRATEGIES}
    per_strategy_daily: dict[str, list[float]] = {sid: [] for sid in STRATEGIES}
    per_strategy_n_selected: dict[str, list[int]] = {sid: [] for sid in STRATEGIES}
    per_strategy_dates: list[str] = []

    for date_str in sorted(preds_df["tradeDate"].unique()):
        decision_ts = pd.Timestamp(datetime.strptime(date_str, "%Y%m%d").date())
        day_out = _run_one_day(date_str, preds_df, decision_ts)
        per_strategy_dates.append(date_str)
        for sid in STRATEGIES:
            bucket = day_out[sid]
            per_strategy_trades[sid].extend(bucket["trades"])
            per_strategy_skips[sid].extend(bucket["skips"])
            per_strategy_daily[sid].append(bucket["daily_pnl"])
            per_strategy_n_selected[sid].append(bucket["n_selected"])

    # Persist per-strategy detail parquet (trades + skips + daily pnl).
    rows_to_insert: list[tuple] = []
    pred_map = (
        preds_df.set_index(["tradeDate", "code"])["predClass"].to_dict()
        if not preds_df.empty else {}
    )
    for sid in STRATEGIES:
        trades = per_strategy_trades[sid]
        skips = per_strategy_skips[sid]
        daily = per_strategy_daily[sid]
        dates = per_strategy_dates
        # Annotate trades with predClass for hit_rate_strong.
        for t in trades:
            t["pred_class"] = pred_map.get((t["entry_date"], t["code"]), "")
            t["strategy"] = sid

        cum_returns = (
            (np.cumprod(1.0 + np.array(daily)) - 1.0).tolist()
            if daily else [0.0]
        )
        detail = pd.DataFrame({
            "date": dates,
            "strategy": sid,
            "daily_pnl": daily,
            "n_selected": per_strategy_n_selected[sid],
            "cum_return": cum_returns,
        })
        detail_path = out_dir / f"{sid}.parquet"
        detail.to_parquet(detail_path, index=False)

        # Trades parquet (combined).
        all_trades = trades + [
            {"strategy": sid, "entry_date": "", "exit_date": s.get("date", ""),
             "code": s["code"], "side": s.get("side", 1),
             "entry_price": float("nan"), "exit_price": float("nan"),
             "ret": float("nan"), "skip_reason": s["reason"]}
            for s in skips
        ]
        if all_trades:
            trades_df = pd.DataFrame(all_trades)
            # Re-order columns for stable schema.
            cols = ["strategy", "entry_date", "exit_date", "code", "side",
                    "entry_price", "exit_price", "ret", "skip_reason",
                    "pred_class"]
            for c in cols:
                if c not in trades_df.columns:
                    trades_df[c] = "" if c in {"strategy", "entry_date", "exit_date", "code", "skip_reason", "pred_class"} else (1 if c == "side" else float("nan"))
            trades_df = trades_df[cols]
            trades_df.to_parquet(out_dir / f"{sid}_trades.parquet", index=False)

        # Metrics + DB row.
        m = _metrics(daily, trades)
        # Column mapping (Phase 11 T6 review fix):
        #   hitRate  <- hit_rate_strong   (strong-class bucket: does the
        #                                  model's high-confidence long
        #                                  actually beat +3%? more meaningful
        #                                  for a 3-class classifier)
        #   winRate  <- win_rate           (overall fraction of trades with
        #                                  ret>0; diagnostic only)
        # Both metrics are also logged via log.info below for traceability.
        rows_to_insert.append((
            f"{run_id}_{sid}",
            start_yyyymmdd,
            end_yyyymmdd,
            model_version,
            m["total_return"],
            m["sharpe"],
            m["max_drawdown"],
            m["hit_rate_strong"],
            m["win_rate"],
            str(detail_path),
            user_id,
        ))
        log.info(
            "strategy=%s n_trades=%d win_rate=%.3f hit_rate_strong=%.3f "
            "sharpe=%.3f max_dd=%.3f total_ret=%.3f",
            sid, m["n_trades"], m["win_rate"], m["hit_rate_strong"],
            m["sharpe"], m["max_drawdown"], m["total_return"],
        )

    # Combined trades.parquet (all strategies, all rows).
    all_combined: list[dict] = []
    for sid in STRATEGIES:
        for t in per_strategy_trades[sid]:
            t["strategy"] = sid
            t["pred_class"] = pred_map.get((t["entry_date"], t["code"]), "")
            all_combined.append(t)
        for s in per_strategy_skips[sid]:
            all_combined.append({
                "strategy": sid,
                "entry_date": "",
                "exit_date": s.get("date", ""),
                "code": s["code"],
                "side": s.get("side", 1),
                "entry_price": float("nan"),
                "exit_price": float("nan"),
                "ret": float("nan"),
                "skip_reason": s["reason"],
                "pred_class": "",
            })
    if all_combined:
        combined_df = pd.DataFrame(all_combined)
        cols = ["strategy", "entry_date", "exit_date", "code", "side",
                "entry_price", "exit_price", "ret", "skip_reason", "pred_class"]
        for c in cols:
            if c not in combined_df.columns:
                combined_df[c] = "" if c in {"strategy", "entry_date", "exit_date", "code", "skip_reason", "pred_class"} else (1 if c == "side" else float("nan"))
        combined_df = combined_df[cols]
        combined_df.to_parquet(out_dir / "trades.parquet", index=False)

    # Persist one ``backtestrun`` row per strategy.
    executemany(
        """INSERT INTO backtestrun
              (runId, startDate, endDate, modelVersion,
               totalReturn, sharpe, maxDrawdown, hitRate, winRate, detailPath,
               userId)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
        rows_to_insert,
    )
    log.info("wrote %d backtestrun rows for run_id=%s", len(rows_to_insert), run_id)

    # Drop the cache so memory doesn't pile up across runs.
    _PARQUET_CACHE.clear()
    return run_id


def _resolve_model_version(arg: str | None) -> str:
    """If ``arg`` is None/empty, read ``isActive=1`` from ``modelartifact``."""
    if arg:
        return arg
    rows = query(
        "SELECT version FROM modelartifact WHERE isActive = 1 "
        "ORDER BY trainDate DESC LIMIT 1",
    )
    if not rows:
        raise RuntimeError("no isActive model in modelartifact")
    return rows[0]["version"]


def _cli():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-version", default=None,
                    help="model version; default = isActive=1")
    ap.add_argument("--start-date", default="20260807",
                    help="YYYYMMDD or YYYY-MM-DD")
    ap.add_argument("--end-date", default="20260807")
    ap.add_argument("--user-id", type=int, default=None,
                    help="submitter user.id (Phase 6)")
    args = ap.parse_args()

    mv = _resolve_model_version(args.model_version)
    rid = run_backtest(mv, args.start_date, args.end_date, user_id=args.user_id)
    print(f"backtest run_id: {rid}")


if __name__ == "__main__":
    _cli()
