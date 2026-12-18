"""CLI 入口：python -m factor_pipeline <command> [args]

This is the single Python entry point invoked by the platform's Node
JobManager for all Phase 11 cron work. Each subcommand runs the
underlying factor-pipeline function and prints a final status line so
the parent process can record success/failure in ``collectionjob``.

Contract (matches ``generate_report.py`` / ``batch_fetch_adjust_factors.py``):
- On success: prints ``STATUS=ok`` on the last line of stdout. For
  subcommands that produce a file (currently none in v1) the script
  prints ``ARTIFACT_PATH=<absolute path>`` instead, so the JobManager
  picks it up via its existing ``/^ARTIFACT_PATH=/`` regex.
- On failure: prints a human-readable message to stderr and exits with
  non-zero; JobManager marks the row ``status='failed'``.

JobManager also keys off exit code, so a subcommand that prints
``STATUS=ok`` but exits non-zero is still recorded as failed.
"""
from __future__ import annotations

import logging
import os
import sys
import traceback
from datetime import datetime, timedelta
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from net_proxy import configure_network  # noqa: E402

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s | %(message)s",
)
log = logging.getLogger("factor_pipeline.__main__")


def _today_yyyymmdd() -> str:
    return datetime.now().strftime("%Y%m%d")


def _today_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def _arg_value(flag: str, default: str) -> str:
    """Read ``flag value`` from argv without pulling in argparse.

    The Node JobManager invokes this module as
    ``python -m factor_pipeline <command> [args]``; optional flags are
    consumed here so a subcommand can be pointed at a specific trading
    date (e.g. ``backfill --date 2026-12-15``) while the cron path keeps
    using today's date.
    """
    if flag in sys.argv:
        index = sys.argv.index(flag)
        if index + 1 < len(sys.argv):
            value = sys.argv[index + 1]
            if not value.startswith("--"):
                return value
    return default


def _ok() -> None:
    # JobManager's ARTIFACT_PATH parser ignores everything that doesn't
    # match the regex, but it ONLY marks success when an artifact is
    # produced. For artifact-less cron work we still want a green row,
    # so we emit the literal ``STATUS=ok`` sentinel on the last line.
    # The Node-side success logic checks ``code === 0 && artifactPath
    # !== null`` for reports, but for ``taskName === "report"`` with
    # ``params.type === "factor_pipeline"`` we accept exit-0 alone —
    # see ``buildCommand`` extension in ``job-manager.ts``.
    print("STATUS=ok")


def _run_ingest_daily() -> int:
    from factor_pipeline.ingest import (
        ingest_lhb,
        ingest_margin,
        ingest_sector,
        ingest_capital_flow,
        ingest_us_futures,
        ingest_regulatory,
        ingest_market_sentiment,
    )
    from factor_pipeline.guba_scraper import scrape_all_universe

    today = _today_yyyymmdd()
    iso = _today_iso()
    n = 0
    n += ingest_lhb(today) or 0
    n += ingest_margin(today) or 0
    n += ingest_sector(today) or 0
    n += ingest_capital_flow(today) or 0
    n += ingest_us_futures(today) or 0
    n += ingest_regulatory(today) or 0
    n += ingest_market_sentiment(today) or 0
    # guba scraper is per-universe; pass today's ISO date as week_start
    # fallback (the underlying function tolerates any ISO date).
    guba = scrape_all_universe(iso)
    if guba and guba > 0:
        n += guba
    return n


def _run_ingest_announcements() -> int:
    from factor_pipeline.ingest import ingest_announcements

    # Announcements are date-only upstream; we attribute yesterday's
    # filings to the next trading day per GC-1 in ingest.py.
    d = (datetime.now() - timedelta(days=1)).strftime("%Y%m%d")
    return ingest_announcements(d) or 0


def _run_ingest_monitor_list() -> int:
    from factor_pipeline.ingest import ingest_monitor_list

    return ingest_monitor_list() or 0


def _run_compute() -> int:
    from factor_pipeline.compute_factors import compute_all

    result = compute_all(_today_iso())
    # ``compute_all`` returns ``dict[str, int]`` with row counts per
    # category; we emit it on stdout for the JobManager log tail.
    print(f"compute_all: {result}")
    return sum(result.values()) if isinstance(result, dict) else 0


def _run_predict() -> int:
    from factor_pipeline.predict import predict_for_date

    # The cron path predicts for today; ``--date`` lets an operator (or the
    # admin backfill workflow) run inference for the latest *trading* day,
    # which is what the parquet spine actually contains.
    date = _arg_value("--date", _today_iso())
    n = predict_for_date(date)
    print(f"predict_for_date: {n} rows")
    return n or 0


def _run_backfill() -> int:
    """Backfill the 9 parquet-derived factors plus their rolling z-score.

    The rolling 60d z-score needs 60 observations per (code, factor)
    series, so the trailing window must cover at least 60 trading days for
    the z-score to become non-NULL. Without this the training matrix is
    empty and ``retrain`` cannot produce a model.
    """
    from factor_pipeline.compute_factors import backfill_parquet_factors_with_zscore

    end_date = _arg_value("--date", _today_iso())
    window = int(_arg_value("--window", os.environ.get("FACTOR_BACKFILL_WINDOW_DAYS", "120")))
    result = backfill_parquet_factors_with_zscore(end_date, window_days=window)
    print(f"backfill: {result}")
    return int(result["rows_written"])


def _run_retrain() -> str:
    from factor_pipeline.train import retrain

    # ``--train-end`` / ``--train-start`` (YYYYMMDD or YYYY-MM-DD) let an
    # operator retrain against a window that actually has factor coverage;
    # the default is "today" with a 365-day look-back.
    train_end = _arg_value("--train-end", _today_iso())
    train_start = _arg_value("--train-start", "")
    version = retrain(train_end, train_start or None)
    print(f"retrain: version={version!r}")
    # ``train.retrain`` returns an empty string when it cannot build a
    # training matrix (no factor x date coverage). That is a hard failure,
    # not a successful no-op: without it the JobManager would mark the
    # job "done" while no model artifact was registered, and the admin UI
    # would show a green "已完成" for a run that produced nothing.
    if not version:
        raise RuntimeError(
            "retrain 未产出模型：训练矩阵为空（因子覆盖不足），"
            "请先运行 compute 流水线补齐 dailyfactor 后重试"
        )
    return version


def _run_backtest() -> str:
    from factor_pipeline.backtest import run_backtest
    from factor_pipeline.db import query_one

    requested_version = _arg_value("--model-version", "active")
    if not requested_version or requested_version == "active":
        m = query_one("SELECT version FROM modelartifact WHERE isActive = 1")
        if not m:
            raise RuntimeError("no active model artifact; cannot run backtest")
        version = m["version"]
    else:
        version = requested_version

    end = _arg_value("--end-date", _today_iso())
    default_start = (datetime.now() - timedelta(days=365)).strftime("%Y-%m-%d")
    start = _arg_value("--start-date", default_start)
    raw_uid = _arg_value("--user-id", "")
    user_id = int(raw_uid) if raw_uid.isdigit() else None

    run_id = run_backtest(version, start, end, user_id=user_id)
    print(f"backtest: run_id={run_id!r} model={version} range={start}..{end}")
    return run_id


def _run_refresh_universe() -> int:
    from factor_pipeline.universe import compute_universe

    monday = (datetime.now() - timedelta(days=datetime.now().weekday())).strftime(
        "%Y-%m-%d"
    )
    n = compute_universe(monday)
    print(f"compute_universe: {n} codes for week starting {monday}")
    return n or 0


def _run_factor_analysis() -> str:
    """Phase 7 — compute correlation / daily IC / decile / coverage.

    Reads --date and --lookback from sys.argv (passed by Node
    buildCommand). Persists output to stdout as JSON; Node captures it
    via the existing log tail mechanism and writes it to
    FactorAnalysisRun.resultsJson.
    """
    import argparse
    import json
    from factor_pipeline.factor_analysis import run_factor_analysis

    ap = argparse.ArgumentParser()
    ap.add_argument("--date", required=True)
    ap.add_argument("--lookback", type=int, default=252)
    # ignore any extra args from the Node side
    args, _unknown = ap.parse_known_args(sys.argv[2:])

    result = run_factor_analysis(args.date, lookback=args.lookback)
    # Emit on stdout so the Node log tail + ARTIFACT_PATH/STATUS parser
    # picks it up; the FactorAnalysisRun row is written from the Node
    # side after this returns (per spec §4.3 trigger path).
    print(json.dumps(result, ensure_ascii=False, default=str))
    return "ok"


COMMANDS = {
    "ingest_daily": _run_ingest_daily,
    "ingest_announcements": _run_ingest_announcements,
    "ingest_monitor": _run_ingest_monitor_list,
    "compute": _run_compute,
    "backfill": _run_backfill,
    "predict": _run_predict,
    "retrain": _run_retrain,
    "backtest": _run_backtest,
    "refresh_universe": _run_refresh_universe,
    "factor_analysis": _run_factor_analysis,
}


def main() -> int:
    if len(sys.argv) < 2:
        print(
            "Usage: python -m factor_pipeline "
            "<ingest_daily|compute|backfill|predict|retrain|backtest|"
            "refresh_universe|ingest_announcements|ingest_monitor|"
            "factor_analysis> [args]",
            file=sys.stderr,
        )
        return 2

    cmd = sys.argv[1]
    fn = COMMANDS.get(cmd)
    if fn is None:
        print(f"unknown command: {cmd}", file=sys.stderr)
        return 2

    configure_network(f"factor_pipeline.{cmd}")
    try:
        fn()
    except Exception as exc:  # noqa: BLE001 - log and surface non-zero exit
        traceback.print_exc()
        print(f"error: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1

    _ok()
    return 0


if __name__ == "__main__":
    sys.exit(main())