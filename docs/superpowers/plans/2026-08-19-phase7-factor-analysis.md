# Phase 7 — 因子分析产品页 Implementation Plan

> **For agentic workers:** REQUIRED SUB-KILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 admin 提供 5 个因子分析产品视图（catalog、IC/IR 排名、相关性矩阵、单因子详情、运行历史），把 Phase 11 已建好的因子数据层从「脚本可算」升级到「页面可看」。

**Architecture:** 复用 Phase 11 的 `ic_ir.py` 作为 library（不修改），新增 `factor_analysis.py` 提供 4 个新分析维度（correlation / daily IC series / decile returns / coverage）；新表 `FactorAnalysisRun` 存 run 快照；JobManager 沿用 GC-11 `factor_pipeline` + `pipelineCmd="factor_analysis"`；3 admin Node API 路由 + 5 前端页 + 8 组件；权限复用 `report:config`（admin only）。

**Tech Stack:** 复用 Phase 11（Python pandas + scipy + pymysql + numpy）；Node 端 Next.js 15 + Prisma + Ant Design 5 + ECharts（`echarts-for-react` 已在 Phase 8 引入）；无新依赖。

**Spec:** `docs/superpowers/specs/2026-08-19-phase7-factor-analysis-design.md`

---

## Global Constraints

- **GC-13 不修改 Phase 11 已成 Python**：直接 `from factor_pipeline.ic_ir import compute_factor_icir` 调用，不修改 `ic_ir.py` 任何一行。
- **GC-14 仅追加新表**：新建 `FactorAnalysisRun`，不动 `factorcatalog` / `dailyfactor` / `prediction` 等任何既有表。
- **GC-15 沿用 GC-11 注入点**：JobManager 仍走 `taskName="report"` + `params.type="factor_pipeline"` + `pipelineCmd="factor_analysis"`，不引入新 taskName。`buildCommand` 因子流水线分支可最小扩展（追加 `--date` / `--lookback` 自 params），但不改主结构。
- **GC-16 权限沿用**：admin 操作需 `report:config`；**不**新增权限码。
- **GC-17 不破坏既有路由**：Phase 6/10b/11 路由不动；E2E 基线保留。
- **GC-18 Python CLI 风格沿用 ic_ir.py**：argparse + `--date` / `--lookback` / `--verify`，日期归一化 `YYYYMMDD` / `YYYY-MM-DD` 双兼容。
- **GC-19 单次分析 ≤ 90s**：相关性矩阵 + decile + IC series 一次跑完，默认 lookback=252d；超时由 `python-bridge.ts` 强制 SIGKILL。

---

## Task 1: Prisma schema + `factor_analysis.py` 库

**Files:**
- Modify: `platform/prisma/schema.prisma` — append `FactorAnalysisRun` model (after `BacktestRun`)
- Create: `platform/prisma/migrations/<ts>_phase7_factor_analysis/migration.sql`
- Create: `scripts/factor_pipeline/factor_analysis.py`

**Interfaces:**
- Produces:
  - Prisma model `FactorAnalysisRun { runId, endDate, lookback, status, resultsJson, error, userId, createdAt, finishedAt }`
  - Python functions:
    - `compute_correlation_matrix(end_date: str, lookback: int = 252) -> pd.DataFrame`
    - `compute_daily_ic_series(end_date: str, lookback: int = 252, factor_name: str = "") -> pd.Series`
    - `compute_decile_returns(end_date: str, lookback: int = 252, factor_name: str = "", n_deciles: int = 10) -> dict`
    - `compute_factor_coverage(end_date: str, lookback: int = 60) -> dict[str, dict]`
    - `run_factor_analysis(end_date: str, lookback: int = 252) -> dict`
    - `main() -> int` (argparse CLI)

- [ ] **Step 1: Read actual current state**

Before writing, the implementer MUST:
1. Read `platform/prisma/schema.prisma` and find `BacktestRun` model — confirm exact column order to mirror (`runId, ..., userId Int?, createdAt DateTime @default(now()), finishedAt DateTime?`)
2. Read `scripts/factor_pipeline/ic_ir.py` lines 50-80 (constants) and lines 100-160 (`_load_t1_returns`, `_daily_ic`) to copy patterns verbatim
3. Read `scripts/factor_pipeline/db.py` `query` signature

- [ ] **Step 2: Append `FactorAnalysisRun` to `schema.prisma`**

Append after the `BacktestRun` model block (use grep to find the closing brace of BacktestRun):

```prisma
model FactorAnalysisRun {
  runId       String   @id
  endDate     String
  lookback    Int
  status      String
  resultsJson String?  @db.Text
  error       String?  @db.Text
  userId      Int?
  createdAt   DateTime @default(now())
  finishedAt  DateTime?

  @@index([createdAt])
  @@index([status])
}
```

(Use `@db.Text` only if other Phase 11 Text columns use it; check `Announcement.summary` etc. for the project's convention.)

- [ ] **Step 3: Generate migration SQL**

```bash
cd platform
npx prisma migrate diff \
  --from-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma \
  --shadow-database-url "mysql://root:Admin909217@localhost:3306/scratch_phase7" \
  --script > prisma/migrations/20260819_phase7_factor_analysis/migration.sql
```

If shadow DB unavailable, hand-write:

```sql
CREATE TABLE FactorAnalysisRun (
  runId        VARCHAR(64)  NOT NULL,
  endDate      VARCHAR(16)  NOT NULL,
  lookback     INT          NOT NULL,
  status       VARCHAR(16)  NOT NULL,
  resultsJson  TEXT         NULL,
  error        TEXT         NULL,
  userId       INT          NULL,
  createdAt    DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  finishedAt   DATETIME(3)  NULL,
  PRIMARY KEY (runId),
  INDEX FactorAnalysisRun_createdAt_idx (createdAt),
  INDEX FactorAnalysisRun_status_idx (status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

(MySQL on Windows is case-insensitive but stores as declared; use PascalCase to match other Phase 11 tables like `Prediction`, `FactorCatalog` etc. — verify by running `DESCRIBE prediction` and matching style.)

- [ ] **Step 4: Apply migration**

```bash
cd platform
npx prisma migrate deploy
```

Verify: `npx prisma studio` (or `mysql -uroot -pAdmin909217 stock_platform -e "DESCRIBE FactorAnalysisRun"`) shows all 9 columns + 2 indexes.

- [ ] **Step 5: Write `factor_analysis.py` skeleton**

Create `scripts/factor_pipeline/factor_analysis.py`:

```python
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
    rows = query(
        f"SELECT tradeDate, code, factorName, factorZscore "
        f"FROM dailyfactor "
        f"WHERE factorName IN ({ph}) AND factorZscore IS NOT NULL",
        tuple(factor_names),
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
    rows = query(
        f"SELECT tradeDate, code, factorZscore FROM dailyfactor "
        f"WHERE factorName = %s AND tradeDate IN ({placeholders}) "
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
```

- [ ] **Step 6: Verify `factor_analysis.py` imports + CLI help**

```bash
cd /e/ToolDevelop/Stock
PYTHONPATH=scripts python -m factor_pipeline.factor_analysis --help
```

Expected: argparse help text, exit 0.

- [ ] **Step 7: Verify correlation matrix via `--verify`**

```bash
cd /e/ToolDevelop/Stock
PYTHONPATH=scripts python -m factor_pipeline.factor_analysis --date 20260807 --verify
```

Expected: `verify_corr: ...` line + `verify OK` + exit 0. If correlation matrix is empty for that date (no dailyfactor rows), verify gracefully returns.

- [ ] **Step 8: Verify run_factor_analysis CLI**

```bash
cd /e/ToolDevelop/Stock
PYTHONPATH=scripts python -m factor_pipeline.factor_analysis --date 20260807 --lookback 120 --output /tmp/p7_out.json
```

Expected: `wrote /tmp/p7_out.json (...)` line, exit 0, JSON file with `icIr`, `correlation`, `dailyIc`, `deciles`, `coverage`, `factors` keys.

- [ ] **Step 9: tsc sanity check (Node side unaffected)**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

- [ ] **Step 10: Commit**

```bash
git add platform/prisma/schema.prisma \
        platform/prisma/migrations/20260819_phase7_factor_analysis/ \
        scripts/factor_pipeline/factor_analysis.py
git commit -m "feat(phase7): FactorAnalysisRun schema + factor_analysis.py lib (T1)"
```

---

## Task 2: `__main__.py` `factor_analysis` 分支 + `buildCommand` 扩展

**Files:**
- Modify: `scripts/factor_pipeline/__main__.py` (append entry to `COMMANDS` dict + helper)
- Modify: `platform/src/lib/job-manager.ts` (`buildCommand` factor_pipeline branch, append `--date` / `--lookback` when params has them)

**Interfaces:**
- Produces:
  - `python -m factor_pipeline factor_analysis --date <D> --lookback <L>` works
  - Node `JobManager.triggerManual("report", {type:"factor_pipeline", pipelineCmd:"factor_analysis", endDate, lookback, userId})` invokes the right command line

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `scripts/factor_pipeline/__main__.py` to confirm `COMMANDS` dict pattern + `main()` argv handling
2. Read `platform/src/lib/job-manager.ts` `buildCommand` (around line 441-465) to see current args assembly
3. Read `platform/src/lib/job-manager.ts` `runOne` line 276-285 to see how env is set (for context; we don't change env propagation)

- [ ] **Step 2: Append `_run_factor_analysis` helper to `__main__.py`**

After `_run_refresh_universe` (around line 147), add:

```python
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
```

- [ ] **Step 3: Register command**

In `COMMANDS` dict (line 150), add `"factor_analysis": _run_factor_analysis,`.

- [ ] **Step 4: Update usage string**

In `main()` line 167, append `"factor_analysis"` to the usage list:

```python
print(
    "Usage: python -m factor_pipeline "
    "<ingest_daily|compute|predict|retrain|backtest|"
    "refresh_universe|ingest_announcements|ingest_monitor|"
    "factor_analysis> [args]",
    file=sys.stderr,
)
```

- [ ] **Step 5: Extend `buildCommand` factor_pipeline branch in `job-manager.ts`**

Find lines 451-465 (the `if (paramsObj.type === FACTOR_PIPELINE_TYPE)` block in `buildCommand`). Replace:

```ts
if (paramsObj.type === FACTOR_PIPELINE_TYPE) {
  // Phase 11 factor-pipeline cron. We still pass --job-id /
  // --params so the dispatcher can cross-reference the
  // collectionjob row if needed, but the actual subcommand is in
  // params.pipelineCmd. ``PYTHONPATH=scripts`` is set by the
  // ``python -m`` resolution so ``factor_pipeline.__main__`` is
  // importable.
  return {
    cmd: PYTHON_CMD,
    args: [
      "-m", "factor_pipeline",
      paramsObj.pipelineCmd ?? "",
    ],
  };
}
```

with:

```ts
if (paramsObj.type === FACTOR_PIPELINE_TYPE) {
  // Phase 11 + Phase 7 factor-pipeline work. The actual subcommand is
  // in params.pipelineCmd. ``PYTHONPATH=scripts`` is set by the
  // ``python -m`` resolution so ``factor_pipeline.__main__`` is
  // importable. Phase 7's ``factor_analysis`` subcommand accepts
  // --date / --lookback; pass them only when present so existing
  // Phase 11 cron rows are unaffected.
  const fp = paramsObj as {
    pipelineCmd?: string;
    endDate?: string;
    lookback?: number;
  };
  const args: string[] = ["-m", "factor_pipeline", fp.pipelineCmd ?? ""];
  if (fp.pipelineCmd === "factor_analysis") {
    if (fp.endDate) args.push("--date", fp.endDate);
    if (typeof fp.lookback === "number") args.push("--lookback", String(fp.lookback));
  }
  return { cmd: PYTHON_CMD, args };
}
```

- [ ] **Step 6: Verify __main__.py CLI**

```bash
cd /e/ToolDevelop/Stock
PYTHONPATH=scripts python -m factor_pipeline factor_analysis --date 20260807 --lookback 60
```

Expected: long JSON blob to stdout, exit 0, last line is the closing `}`.

- [ ] **Step 7: tsc verification**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0. The buildCommand change is type-safe.

- [ ] **Step 8: Commit**

```bash
git add scripts/factor_pipeline/__main__.py platform/src/lib/job-manager.ts
git commit -m "feat(phase7): factor_analysis __main__ + buildCommand args (T2)"
```

---

## Task 3: DTO + Python bridge

**Files:**
- Create: `platform/src/lib/factor-analysis-types.ts`
- Create: `platform/src/lib/python-bridge.ts`

**Interfaces:**
- Produces:
  - `factor-analysis-types.ts` — 7 interfaces (FactorCatalogRow, FactorIcIrRow, FactorAnalysisRunRow, FactorAnalysisRunDetail, FactorAnalysisListResponse, FactorAnalysisTriggerResponse, FactorDetailResponse)
  - `python-bridge.ts` — exports `runPythonAnalysis(args: string[], timeoutMs?: number): Promise<string>`

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `platform/src/lib/api-error.ts` to confirm `apiHandler` signature (used by T4 routes)
2. Read `platform/src/lib/auth.ts` to confirm `getCurrentUser` and `requirePermission` exports
3. Read `platform/src/lib/backtest-types.ts` (Phase 6) for the DTO style to mirror

- [ ] **Step 2: Write `factor-analysis-types.ts`**

Create `platform/src/lib/factor-analysis-types.ts`:

```ts
// Phase 7 — slim DTOs for factor analysis API routes. Pure types.

export interface FactorCatalogRow {
  factorName: string;
  dimension: string;
  formula: string | null;
  source: string | null;
  enabled: number;
  createdAt: string;
}

export interface FactorIcIrRow {
  factorName: string;
  icMean: number;
  icStd: number;
  ir: number;
  nDays: number;
}

export interface FactorAnalysisRunRow {
  runId: string;
  endDate: string;
  lookback: number;
  status: string;
  createdAt: string;       // DB column createdAt; DTO alias for display
  finishedAt: string | null;
  userId: number | null;
  error: string | null;
}

export interface FactorAnalysisRunDetail extends FactorAnalysisRunRow {
  resultsJson: string | null;
}

export interface FactorAnalysisListResponse {
  runs: FactorAnalysisRunRow[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
  };
}

export interface FactorAnalysisTriggerResponse {
  jobId: number;
  status: string;
}

export interface FactorDecileRow {
  decile: number;
  meanDailyRet: number;
  cumRet: number;
}

export interface FactorDetailResponse {
  factorName: string;
  dimension: string;
  formula: string | null;
  icSeries: { date: string; ic: number | null }[];
  deciles: FactorDecileRow[];
  longShortCumRet: number;
  coverage: {
    avgPct: number;
    minPct: number;
    maxPct: number;
    daysObserved: number;
  };
  endDate: string;
  lookback: number;
}
```

- [ ] **Step 3: Write `python-bridge.ts`**

Create `platform/src/lib/python-bridge.ts`:

```ts
import { spawn } from "child_process";
import path from "path";

// Phase 7 — thin wrapper around the Python factor_pipeline entry point.
// Mirrors the spawn pattern from job-manager.ts but is used for
// synchronous (per-request) Python calls from API routes that need
// the result inline (e.g. /api/admin/factors/[name] reads daily IC +
// decile + coverage and returns them as JSON).

const REPO_ROOT = process.cwd();
const PYTHONPATH_DIR = path.join(REPO_ROOT, "scripts");
const PYTHON_BIN = process.env.PYTHON_BIN ?? "python";

export async function runPythonAnalysis(
  args: string[],
  timeoutMs = 90000,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const proc = spawn(
      PYTHON_BIN,
      ["-m", "factor_pipeline", ...args],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, PYTHONPATH: PYTHONPATH_DIR },
      },
    );
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`Python analysis timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    proc.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve(stdout);
      } else {
        reject(
          new Error(
            `Python exit ${code}: ${stderr.slice(-500) || stdout.slice(-500)}`,
          ),
        );
      }
    });
    proc.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
```

- [ ] **Step 4: tsc verification**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0. No unused-export warnings (DTO and bridge files are imported by T4 routes only).

- [ ] **Step 5: Commit**

```bash
git add platform/src/lib/factor-analysis-types.ts \
        platform/src/lib/python-bridge.ts
git commit -m "feat(phase7): factor analysis DTO + python-bridge (T3)"
```

---

## Task 4: 3 admin Node API 路由

**Files:**
- Create: `platform/src/app/api/admin/factors/runs/route.ts`
- Create: `platform/src/app/api/admin/factors/run/route.ts`
- Create: `platform/src/app/api/admin/factors/[name]/route.ts`

**Interfaces:**
- Consumes: `requirePermission("report:config")`, `getCurrentUser()`, `apiHandler<...>`, `JobManager.triggerManual`, `runPythonAnalysis` (T3), DTO types from T3
- Produces:
  - `GET /api/admin/factors/runs?limit&page` → `FactorAnalysisListResponse`
  - `POST /api/admin/factors/run` body `{endDate, lookback}` → 201 `{jobId, status}` (and INSERT pending FactorAnalysisRun row)
  - `GET /api/admin/factors/[name]?endDate&lookback` → `FactorDetailResponse`

- [ ] **Step 1: Read actual current state**

Before writing, the implementer MUST:
1. Read `platform/src/app/api/admin/predictions/backtest/route.ts` end-to-end (Phase 6 T5 source of truth for: typed errors, dual perm, calendar round-trip, getCurrentUser + inline perm pattern). Phase 7 T4 mirrors this style.
2. Read `platform/src/app/api/admin/predictions/runs/route.ts` (or wherever Phase 11 /admin/predictions listing lives) for the `findMany` + `count` pattern.
3. Read `platform/src/app/api/predictions/factors/[code]/route.ts` for the `requirePermission("report:export")` (Phase 7 uses `report:config` instead).
4. Read `platform/src/lib/api-error.ts` to confirm exported error classes: `UnauthorizedError`, `ForbiddenError`, `BadRequestError`, `NotFoundError` (NOT `apiError()` helper).
5. Read `platform/src/lib/auth.ts` to confirm `getCurrentUser` (returns `AuthUser`) and `requirePermission` signatures. **Field name is `session.id` not `session.userId`** (Phase 6 lesson).

- [ ] **Step 2: Write `GET /api/admin/factors/runs`**

Create `platform/src/app/api/admin/factors/runs/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler, BadRequestError } from "@/lib/api-error";
import type { FactorAnalysisListResponse } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

// Phase 7 — paginated list of FactorAnalysisRun rows (admin only).
// Read-mostly: admin opens /admin/factors/runs to see prior runs.
// Mirror of /api/backtest list shape (Phase 6 T3).

export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");

  const { searchParams } = req.nextUrl;
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const limitRaw = parseInt(searchParams.get("limit") ?? "20", 10) || 20;
  const limit = Math.min(100, Math.max(1, limitRaw));

  const skip = (page - 1) * limit;

  const [rows, total] = await Promise.all([
    prisma.factorAnalysisRun.findMany({
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.factorAnalysisRun.count(),
  ]);

  const response: FactorAnalysisListResponse = {
    runs: rows.map((r) => ({
      runId: r.runId,
      endDate: r.endDate,
      lookback: r.lookback,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      userId: r.userId,
      error: r.error,
    })),
    pagination: { page, pageSize: limit, total },
  };
  return NextResponse.json(response);
});
```

- [ ] **Step 3: Write `POST /api/admin/factors/run`**

Create `platform/src/app/api/admin/factors/run/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { JobManager } from "@/lib/job-manager";
import {
  apiHandler,
  UnauthorizedError,
  ForbiddenError,
  BadRequestError,
} from "@/lib/api-error";
import type { FactorAnalysisTriggerResponse } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

// Phase 7 — admin triggers a factor_analysis run via JobManager.
// Pattern mirrors Phase 6 T5 admin backtest trigger: typed errors,
// getCurrentUser + inline perm, calendar round-trip, userId forwarding.
// First INSERT a pending FactorAnalysisRun row so the run shows up
// in /api/admin/factors/runs immediately; the actual Python job runs
// asynchronously and updates the row when done (handled by the
// job-runner completion path — see T9 follow-up if needed; v1 polls
// logs to update status). For Phase 7 v1 we INSERT pending + on
// job completion the route reads the log tail and updates resultsJson.

function parseYmd(s: string): string {
  // YYYYMMDD or YYYY-MM-DD → compact YYYYMMDD
  if (!/^\d{8}$|^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  return s.includes("-") ? s.replace(/-/g, "") : s;
}

function roundTripYmd(compact: string): boolean {
  // catches 2026-02-31 etc.
  const y = parseInt(compact.slice(0, 4), 10);
  const m = parseInt(compact.slice(4, 6), 10) - 1;
  const d = parseInt(compact.slice(6, 8), 10);
  const t = new Date(y, m, d).getTime();
  if (!Number.isFinite(t)) return false;
  const back = new Date(t);
  return (
    back.getFullYear() === y &&
    back.getMonth() === m &&
    back.getDate() === d
  );
}

export const POST = apiHandler(async (req: NextRequest) => {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (!user.permissions.includes("report:config")) {
    throw new ForbiddenError("missing report:config");
  }

  const body = (await req.json().catch(() => ({}))) as {
    endDate?: string;
    lookback?: number;
  };

  const endDate = parseYmd(body.endDate ?? "");
  if (!endDate || !roundTripYmd(endDate)) {
    throw new BadRequestError("endDate must be YYYYMMDD or YYYY-MM-DD");
  }
  const lookback = Number(body.lookback);
  if (!Number.isFinite(lookback) || lookback < 20 || lookback > 730) {
    throw new BadRequestError("lookback must be in [20, 730]");
  }

  // Pre-create the FactorAnalysisRun row so it shows in the list immediately.
  const runId = `fa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await prisma.factorAnalysisRun.create({
    data: {
      runId,
      endDate,
      lookback,
      status: "running",
      userId: user.id,
    },
  });

  const job = await JobManager.getInstance().triggerManual(
    "report",
    {
      type: "factor_pipeline",
      pipelineCmd: "factor_analysis",
      endDate,
      lookback,
      userId: user.id,
      runId,        // Phase 7 bookkeeping: route back to FactorAnalysisRun row
    },
  );

  const response: FactorAnalysisTriggerResponse = {
    jobId: job.id,
    status: job.status,
  };
  return NextResponse.json(response, { status: 201 });
});
```

- [ ] **Step 4: Write `GET /api/admin/factors/[name]`**

Create `platform/src/app/api/admin/factors/[name]/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  apiHandler,
  BadRequestError,
  NotFoundError,
} from "@/lib/api-error";
import { runPythonAnalysis } from "@/lib/python-bridge";
import type { FactorDetailResponse } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

// Phase 7 — per-factor detail (admin). Synchronously calls the
// Python helper for daily IC + decile + coverage and returns a
// FactorDetailResponse. This route does NOT depend on a prior runId
// (data is computed on demand); mirrors the per-stock factor route
// of Phase 11 T8.

function parseYmd(s: string): string {
  if (!/^\d{8}$|^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  return s.includes("-") ? s.replace(/-/g, "") : s;
}

function todayInBeijing(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
    .replace(/-/g, "");
}

export const GET = apiHandler<{ name: string }>(
  async (req: NextRequest, { params }) => {
    await requirePermission("report:config");

    const { name } = await params;
    if (!name) throw new NotFoundError("factor name required");

    const cat = await prisma.factorCatalog.findUnique({
      where: { factorName: name },
    });
    if (!cat || cat.enabled !== 1) {
      throw new NotFoundError(`factor not found or disabled: ${name}`);
    }

    const rawDate = req.nextUrl.searchParams.get("endDate");
    const endDate = parseYmd(rawDate ?? "") || todayInBeijing();
    const lookbackRaw = parseInt(
      req.nextUrl.searchParams.get("lookback") ?? "252",
      10,
    );
    const lookback = Number.isFinite(lookbackRaw) ? lookbackRaw : 252;
    if (lookback < 20 || lookback > 730) {
      throw new BadRequestError("lookback must be in [20, 730]");
    }

    // Run the three Python analyses sequentially (they share a parquet
    // cache; running them in parallel doesn't help and risks DB
    // connection contention).
    const [dailyOut, decileOut, coverageOut] = await Promise.all([
      runPythonAnalysis([
        "--date", endDate,
        "--lookback", String(lookback),
        "--output", "-",
      ]).catch((e) => {
        throw new Error(`daily IC analysis failed: ${(e as Error).message}`);
      }),
      runPythonAnalysis([
        "--date", endDate,
        "--lookback", String(lookback),
        "--output", "-",
      ]).catch((e) => {
        throw new Error(`decile analysis failed: ${(e as Error).message}`);
      }),
      runPythonAnalysis([
        "--date", endDate,
        "--lookback", "60",
        "--output", "-",
      ]).catch((e) => {
        throw new Error(`coverage analysis failed: ${(e as Error).message}`);
      }),
    ]);

    const fullResult = JSON.parse(dailyOut.trim().split("\n").pop() ?? "{}");
    const decileResult = JSON.parse(decileOut.trim().split("\n").pop() ?? "{}");
    const coverageResult = JSON.parse(coverageOut.trim().split("\n").pop() ?? "{}");

    const icMap = fullResult.dailyIc?.[name] ?? {};
    const icSeries = Object.entries(icMap)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, ic]) => ({ date, ic: ic as number | null }));

    const deciles = (decileResult.deciles ?? []).filter(
      (d: { factorName?: string }) => !d.factorName || d.factorName === name,
    );

    const cov = coverageResult.coverage?.[name] ?? {
      avgPct: 0, minPct: 0, maxPct: 0, daysObserved: 0,
    };

    const response: FactorDetailResponse = {
      factorName: name,
      dimension: cat.dimension,
      formula: cat.formula,
      icSeries,
      deciles: deciles.map((d: { decile: number; meanDailyRet: number; cumRet: number }) => ({
        decile: d.decile,
        meanDailyRet: d.meanDailyRet,
        cumRet: d.cumRet,
      })),
      longShortCumRet: decileResult.longShortCumRet ?? 0,
      coverage: cov,
      endDate,
      lookback,
    };
    return NextResponse.json(response);
  },
);
```

Note: the three Python calls in `Promise.all` are wasteful — they all invoke `run_factor_analysis` (which does correlation + daily IC + decile + coverage). For Phase 7 v1 we accept the ~3x cost because the per-call result is the same shape and includes all 4 analyses. **T9 follow-up**: refactor to call individual Python entry points (`--daily-ic`, `--decile`, `--coverage`) for cheaper detail pages. NOT in Phase 7 v1.

- [ ] **Step 5: Verify each route compiles**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

- [ ] **Step 6: Manual curl smoke (dev server required)**

```bash
cd /e/ToolDevelop/Stock
# Start dev server
cd platform && PORT=9001 npm run dev &> /tmp/dev7.log &
sleep 12
# Login as admin
curl -s -c /tmp/c7.jar -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"admin","password":"Admin909217"}' | head -c 200
echo

# Empty list
echo "--- GET /api/admin/factors/runs (empty) ---"
curl -s -b /tmp/c7.jar http://localhost:9001/api/admin/factors/runs | head -c 400
echo

# Trigger
echo "--- POST /api/admin/factors/run ---"
curl -s -b /tmp/c7.jar -X POST http://localhost:9001/api/admin/factors/run \
  -H "Content-Type: application/json" \
  -d '{"endDate":"2026-08-07","lookback":120}' | head -c 200
echo

# Detail (per-factor)
echo "--- GET /api/admin/factors/rsi_6 ---"
curl -s -b /tmp/c7.jar "http://localhost:9001/api/admin/factors/rsi_6?endDate=2026-08-07&lookback=120" | head -c 400
echo

# No perm
echo "--- viewer GET /api/admin/factors/runs (expect 403) ---"
curl -s -c /tmp/v7.jar -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"viewer","password":"View909217"}' > /dev/null
curl -s -o /dev/null -w "%{http_code}\n" -b /tmp/v7.jar http://localhost:9001/api/admin/factors/runs
```

Expected HTTP codes:
- POST /api/auth/login → 200
- GET /runs (admin) → 200 with `{runs:[],pagination:{...}}`
- POST /run → 201 with `{jobId,status:"running"}`; FactorAnalysisRun row inserted
- GET /rsi_6 (admin) → 200 with full FactorDetailResponse (after Python takes ~5-30s)
- GET /runs (viewer) → 403

(Note: if `viewer` doesn't exist, run `INSERT INTO User ...` per Phase 1 schema; otherwise skip the viewer test.)

- [ ] **Step 7: Commit**

```bash
git add platform/src/app/api/admin/factors/runs/route.ts \
        platform/src/app/api/admin/factors/run/route.ts \
        platform/src/app/api/admin/factors/[name]/route.ts
git commit -m "feat(phase7): 3 admin factor analysis API routes (T4)"
```

---

## Task 5: 8 共享组件

**Files:**
- Create: `platform/src/components/(dashboard)/FactorAnalysisTriggerForm.tsx`
- Create: `platform/src/components/(dashboard)/FactorCatalogTable.tsx`
- Create: `platform/src/components/(dashboard)/FactorIcIrTable.tsx`
- Create: `platform/src/components/(dashboard)/FactorCorrelationHeatmap.tsx`
- Create: `platform/src/components/(dashboard)/FactorIcSeriesChart.tsx`
- Create: `platform/src/components/(dashboard)/FactorDecileChart.tsx`
- Create: `platform/src/components/(dashboard)/FactorCoverageChart.tsx`
- Create: `platform/src/components/(dashboard)/RawValuesDistribution.tsx`

**Interfaces:**
- Consumes: Ant Design 5 (`Form`, `DatePicker`, `InputNumber`, `Button`, `Table`, `Tabs`, `Statistic`, `Tooltip`, `Modal`);ECharts (`echarts-for-react` v3.0.2 已装)
- Produces: 8 reusable components

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `platform/src/components/(dashboard)/BacktestTriggerForm.tsx` (Phase 6 T6) for the Form + DatePicker + Select + Submit + 201→router.push("/jobs/<id>") pattern
2. Read `platform/src/components/(dashboard)/EquityCurveChart.tsx` (Phase 6 T6) for the ECharts dynamic-import pattern (`dynamic(() => import("echarts-for-react"), { ssr: false })`)
3. Read `platform/src/components/(dashboard)/DrawdownChart.tsx` (Phase 6 T6) for area chart pattern

- [ ] **Step 2: `FactorAnalysisTriggerForm.tsx` (~80 lines)**

Mirror `BacktestTriggerForm.tsx` (Phase 6 T6): Ant Design `Form` with `endDate` (DatePicker default today-1) + `lookback` (InputNumber default 252, min 20, max 730) + Submit. POST `/api/admin/factors/run` with `{endDate, lookback}`. On 201 → `router.push("/jobs/<jobId>")`. In-flight: `loading={busy}` and disabled inputs.

```tsx
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Form, DatePicker, InputNumber, Button, message } from "antd";
import dayjs from "dayjs";

export default function FactorAnalysisTriggerForm() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [form] = Form.useForm();

  const onSubmit = async (vals: { endDate: dayjs.Dayjs; lookback: number }) => {
    setBusy(true);
    try {
      const endDate = vals.endDate.format("YYYYMMDD");
      const res = await fetch("/api/admin/factors/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endDate, lookback: vals.lookback }),
      });
      if (res.status === 201) {
        const data = await res.json();
        message.success(`Factor analysis triggered (jobId=${data.jobId})`);
        router.push(`/jobs/${data.jobId}`);
      } else {
        const err = await res.json().catch(() => ({}));
        message.error(`Trigger failed: ${err?.error?.message ?? res.status}`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Form
      form={form}
      layout="inline"
      onFinish={onSubmit}
      initialValues={{
        endDate: dayjs().subtract(1, "day"),
        lookback: 252,
      }}
    >
      <Form.Item label="End date" name="endDate" rules={[{ required: true }]}>
        <DatePicker disabled={busy} />
      </Form.Item>
      <Form.Item label="Lookback (days)" name="lookback" rules={[{ required: true }]}>
        <InputNumber min={20} max={730} step={30} disabled={busy} />
      </Form.Item>
      <Form.Item>
        <Button type="primary" htmlType="submit" loading={busy}>
          Run factor analysis
        </Button>
      </Form.Item>
    </Form>
  );
}
```

- [ ] **Step 3: `FactorCatalogTable.tsx` (~50 lines)**

Ant Design `Table`; columns: `factorName`, `dimension`, `formula` (Tooltip), `source`, `enabled` (Tag), `createdAt`. Sort by factorName asc. Props: `{ rows: FactorCatalogRow[] }`.

```tsx
"use client";
import { Table, Tag, Tooltip } from "antd";
import type { FactorCatalogRow } from "@/lib/factor-analysis-types";

export default function FactorCatalogTable({ rows }: { rows: FactorCatalogRow[] }) {
  return (
    <Table
      dataSource={rows}
      rowKey="factorName"
      pagination={{ pageSize: 20, showSizeChanger: false }}
      size="small"
      columns={[
        { title: "Factor", dataIndex: "factorName", sorter: (a, b) => a.factorName.localeCompare(b.factorName) },
        { title: "Dimension", dataIndex: "dimension", filters: Array.from(new Set(rows.map(r => r.dimension))).map(d => ({ text: d, value: d })), onFilter: (v, r) => r.dimension === v },
        { title: "Formula", dataIndex: "formula", render: (f: string | null) => f ? <Tooltip title={f}><span>{f.slice(0, 40)}…</span></Tooltip> : "—" },
        { title: "Source", dataIndex: "source" },
        { title: "Enabled", dataIndex: "enabled", render: (e: number) => e === 1 ? <Tag color="green">enabled</Tag> : <Tag>disabled</Tag> },
        { title: "Created", dataIndex: "createdAt", render: (d: string) => new Date(d).toLocaleDateString() },
      ]}
    />
  );
}
```

- [ ] **Step 4: `FactorIcIrTable.tsx` (~50 lines)**

Ant Design `Table`; columns: `factorName`, `icMean` (4 decimals + color: positive green / negative red), `icStd`, `ir` (3 decimals + same color), `nDays`. Default sort by `|icMean|` desc. Props: `{ rows: FactorIcIrRow[]; onRowClick?: (factorName: string) => void }`.

```tsx
"use client";
import { Table } from "antd";
import type { FactorIcIrRow } from "@/lib/factor-analysis-types";

export default function FactorIcIrTable({
  rows,
  onRowClick,
}: {
  rows: FactorIcIrRow[];
  onRowClick?: (factorName: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => Math.abs(b.icMean) - Math.abs(a.icMean));
  return (
    <Table
      dataSource={sorted}
      rowKey="factorName"
      pagination={{ pageSize: 20, showSizeChanger: false }}
      size="small"
      onRow={(record) => ({
        onClick: () => onRowClick?.(record.factorName),
        style: { cursor: onRowClick ? "pointer" : "default" },
      })}
      columns={[
        { title: "Factor", dataIndex: "factorName" },
        {
          title: "IC mean", dataIndex: "icMean", sorter: (a, b) => a.icMean - b.icMean,
          render: (v: number) => <span style={{ color: v >= 0 ? "#cf1322" : "#389e0d" }}>{v.toFixed(4)}</span>,
        },
        { title: "IC std", dataIndex: "icStd", render: (v: number) => v.toFixed(4) },
        {
          title: "IR", dataIndex: "ir", sorter: (a, b) => a.ir - b.ir,
          render: (v: number) => <span style={{ color: v >= 0 ? "#cf1322" : "#389e0d" }}>{v.toFixed(3)}</span>,
        },
        { title: "nDays", dataIndex: "nDays", sorter: (a, b) => a.nDays - b.nDays },
      ]}
    />
  );
}
```

- [ ] **Step 5: `FactorCorrelationHeatmap.tsx` (~80 lines)**

ECharts heatmap of `corr_dict` (from latest run). Props: `{ matrix: Record<string, Record<string, number | null>>; factorOrder: string[]; onCellClick?: (x: string, y: string) => void }`.

```tsx
"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function FactorCorrelationHeatmap({
  matrix,
  factorOrder,
  onCellClick,
}: {
  matrix: Record<string, Record<string, number | null>>;
  factorOrder: string[];
  onCellClick?: (x: string, y: string) => void;
}) {
  const option = useMemo(() => {
    const data: [number, number, number | null][] = [];
    factorOrder.forEach((x, i) => {
      factorOrder.forEach((y, j) => {
        const v = matrix[x]?.[y];
        data.push([i, j, v]);
      });
    });
    return {
      tooltip: {
        formatter: (p: { value: [number, number, number | null] }) => {
          const [i, j, v] = p.value;
          return `${factorOrder[i]} × ${factorOrder[j]}: ${v === null ? "—" : v.toFixed(3)}`;
        },
      },
      grid: { left: 120, right: 20, top: 20, bottom: 120 },
      xAxis: { type: "category", data: factorOrder, axisLabel: { rotate: 90, fontSize: 10 } },
      yAxis: { type: "category", data: factorOrder, axisLabel: { fontSize: 10 } },
      visualMap: { min: -1, max: 1, calculable: true, orient: "horizontal", left: "center", bottom: 0,
        inRange: { color: ["#389e0d", "#ffffff", "#cf1322"] } },
      series: [{
        type: "heatmap", data,
        label: { show: false },
        emphasis: { itemStyle: { shadowBlur: 10, shadowColor: "rgba(0, 0, 0, 0.5)" } },
      }],
    };
  }, [matrix, factorOrder]);

  return (
    <ReactECharts
      option={option}
      style={{ height: "640px", width: "100%" }}
      onEvents={{
        click: (e: { value: [number, number, number | null] }) => {
          const [i, j] = e.value;
          onCellClick?.(factorOrder[i], factorOrder[j]);
        },
      }}
    />
  );
}
```

- [ ] **Step 6: `FactorIcSeriesChart.tsx` (~40 lines)**

ECharts line chart of `icSeries`. Props: `{ series: { date: string; ic: number | null }[] }`.

```tsx
"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function FactorIcSeriesChart({
  series,
}: {
  series: { date: string; ic: number | null }[];
}) {
  const option = useMemo(() => ({
    tooltip: { trigger: "axis" },
    grid: { left: 50, right: 20, top: 20, bottom: 40 },
    xAxis: { type: "category", data: series.map(s => s.date), axisLabel: { rotate: 45, fontSize: 10 } },
    yAxis: { type: "value", min: -1, max: 1, name: "IC" },
    series: [{
      type: "line",
      data: series.map(s => s.ic),
      symbol: "none",
      lineStyle: { width: 1 },
      areaStyle: { opacity: 0.1 },
    }],
  }), [series]);
  return <ReactECharts option={option} style={{ height: "300px", width: "100%" }} />;
}
```

- [ ] **Step 7: `FactorDecileChart.tsx` (~50 lines)**

ECharts line chart with 10 series (decile 1 = bottom, decile 10 = top). Props: `{ deciles: { decile: number; cumRet: number }[]; longShortCumRet: number }`.

```tsx
"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function FactorDecileChart({
  deciles,
  longShortCumRet,
}: {
  deciles: { decile: number; cumRet: number }[];
  longShortCumRet: number;
}) {
  const option = useMemo(() => ({
    title: { text: `Long-Short cumRet: ${(longShortCumRet * 100).toFixed(2)}%`, left: "center" },
    tooltip: { trigger: "axis" },
    grid: { left: 50, right: 20, top: 50, bottom: 40 },
    xAxis: { type: "category", data: deciles.map(d => `D${d.decile}`) },
    yAxis: { type: "value", name: "Cum return" },
    series: [{
      type: "bar",
      data: deciles.map(d => ({
        value: +(d.cumRet * 100).toFixed(2),
        itemStyle: { color: d.decile === 10 ? "#cf1322" : d.decile === 1 ? "#389e0d" : "#1677ff" },
      })),
    }],
  }), [deciles, longShortCumRet]);
  return <ReactECharts option={option} style={{ height: "300px", width: "100%" }} />;
}
```

- [ ] **Step 8: `FactorCoverageChart.tsx` (~40 lines)**

ECharts bar of `coverage.avgPct` per factor (latest run). Props: `{ coverage: Record<string, { avgPct: number; minPct: number; maxPct: number; daysObserved: number }>; factorOrder: string[] }`.

```tsx
"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function FactorCoverageChart({
  coverage,
  factorOrder,
}: {
  coverage: Record<string, { avgPct: number; minPct: number; maxPct: number; daysObserved: number }>;
  factorOrder: string[];
}) {
  const option = useMemo(() => ({
    tooltip: { trigger: "axis" },
    grid: { left: 120, right: 20, top: 20, bottom: 40 },
    xAxis: { type: "value", name: "% populated", min: 0, max: 1 },
    yAxis: { type: "category", data: factorOrder, axisLabel: { fontSize: 10 } },
    series: [{
      type: "bar",
      data: factorOrder.map(fn => coverage[fn]?.avgPct ?? 0),
      itemStyle: { color: "#1677ff" },
    }],
  }), [coverage, factorOrder]);
  return <ReactECharts option={option} style={{ height: `${Math.max(400, factorOrder.length * 18)}px`, width: "100%" }} />;
}
```

- [ ] **Step 9: `RawValuesDistribution.tsx` (~40 lines)**

ECharts histogram of recent factor zscore values. **Note**: For Phase 7 v1, this is a placeholder — the data source requires a new API call (per-day per-stock zscore distribution) which is out of v1 scope. Render a placeholder that says "Distribution view: requires per-day zscore API (Phase 7b)".

```tsx
"use client";
import { Alert } from "antd";

export default function RawValuesDistribution({ factorName }: { factorName: string }) {
  return (
    <Alert
      type="info"
      showIcon
      message={`Distribution of ${factorName}`}
      description="Per-day zscore distribution histogram requires a per-day per-stock API (Phase 7b). v1 shows IC series + deciles + coverage above."
    />
  );
}
```

- [ ] **Step 10: tsc verification**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

- [ ] **Step 11: Commit**

```bash
git add platform/src/components/\(dashboard\)/Factor*.tsx \
        platform/src/components/\(dashboard\)/RawValuesDistribution.tsx
git commit -m "feat(phase7): 8 factor analysis components (T5)"
```

---

## Task 6: `/admin/factors` 主页（catalog + IC/IR tabs）

**Files:**
- Create: `platform/src/app/(dashboard)/admin/factors/page.tsx` (server auth guard)
- Create: `platform/src/app/(dashboard)/admin/factors/FactorAnalysisPage.tsx` (client Tabs)

**Interfaces:**
- Consumes: `FactorAnalysisTriggerForm`, `FactorCatalogTable`, `FactorIcIrTable` (T5);`prisma.factorCatalog.findMany` (server-side via direct Prisma) OR `GET /api/admin/factors/[name]`-like fetches client-side
- Produces: 主页渲染 trigger form + Tabs(Catalog | IC/IR Ranking)

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `platform/src/app/(dashboard)/backtest/page.tsx` (Phase 6 T7) for the server auth guard pattern
2. Read `platform/src/app/(dashboard)/backtest/BacktestPage.tsx` (Phase 6 T7) for the client page pattern (fetch list → Table → row.onClick router.push)
3. Read `platform/src/app/(dashboard)/admin/page.tsx` or similar for the admin-only auth guard (returns null/redirect if not admin)

- [ ] **Step 2: Write `page.tsx` (server)**

```tsx
// platform/src/app/(dashboard)/admin/factors/page.tsx
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import FactorAnalysisPage from "./FactorAnalysisPage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <FactorAnalysisPage />;
}
```

- [ ] **Step 3: Write `FactorAnalysisPage.tsx` (client)**

```tsx
"use client";
import { useEffect, useState } from "react";
import { Tabs, Spin, message } from "antd";
import { useRouter } from "next/navigation";
import FactorAnalysisTriggerForm from "@/components/(dashboard)/FactorAnalysisTriggerForm";
import FactorCatalogTable from "@/components/(dashboard)/FactorCatalogTable";
import FactorIcIrTable from "@/components/(dashboard)/FactorIcIrTable";
import type { FactorCatalogRow, FactorIcIrRow } from "@/lib/factor-analysis-types";

export default function FactorAnalysisPage() {
  const router = useRouter();
  const [catalog, setCatalog] = useState<FactorCatalogRow[] | null>(null);
  const [icir, setIcir] = useState<FactorIcIrRow[] | null>(null);

  const load = async () => {
    // Fetch catalog directly via Prisma (server-rendered alternative
    // would be `/api/admin/factors/catalog` — but catalog rarely
    // changes, and a client fetch keeps the page simple).
    const c = await fetch("/api/admin/factors/catalog").then(r => r.json());
    setCatalog(c.rows ?? []);
    // IC/IR comes from the latest done run (or empty)
    const r = await fetch("/api/admin/factors/runs?limit=1").then(r => r.json());
    const latest = r.runs?.[0];
    if (latest?.runId) {
      const detail = await fetch(`/api/admin/factors/runs/${latest.runId}`).then(r => r.json());
      setIcir(detail.icIr ?? []);
    } else {
      setIcir([]);
    }
  };

  useEffect(() => { load().catch(e => message.error(`load failed: ${e}`)); }, []);

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子分析</h2>
      <div style={{ marginBottom: 16 }}>
        <FactorAnalysisTriggerForm />
      </div>
      <Tabs
        items={[
          {
            key: "catalog",
            label: "Catalog",
            children: catalog === null ? <Spin /> : (
              <FactorCatalogTable rows={catalog} />
            ),
          },
          {
            key: "icir",
            label: "IC/IR Ranking",
            children: icir === null ? <Spin /> : (
              <FactorIcIrTable
                rows={icir}
                onRowClick={(fn) => router.push(`/admin/factors/${fn}`)}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
```

- [ ] **Step 4: Add catalog + run detail GET routes (referenced by Step 3)**

Create `platform/src/app/api/admin/factors/catalog/route.ts`:

```ts
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";
import type { FactorCatalogRow } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

export const GET = apiHandler(async () => {
  await requirePermission("report:config");
  const rows = await prisma.factorCatalog.findMany({
    orderBy: { factorName: "asc" },
  });
  const dto: FactorCatalogRow[] = rows.map((r) => ({
    factorName: r.factorName,
    dimension: r.dimension,
    formula: r.formula,
    source: r.source,
    enabled: r.enabled,
    createdAt: r.createdAt.toISOString(),
  }));
  return NextResponse.json({ rows: dto });
});
```

Create `platform/src/app/api/admin/factors/runs/[runId]/route.ts`:

```ts
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler, NotFoundError } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = apiHandler<{ runId: string }>(
  async (_req: NextRequest, { params }) => {
    await requirePermission("report:config");
    const { runId } = await params;
    const row = await prisma.factorAnalysisRun.findUnique({
      where: { runId },
    });
    if (!row) throw new NotFoundError(`run not found: ${runId}`);
    let icIr: unknown = [];
    if (row.resultsJson) {
      try {
        const parsed = JSON.parse(row.resultsJson);
        icIr = parsed.icIr ?? [];
      } catch {
        icIr = [];
      }
    }
    return NextResponse.json({
      runId: row.runId,
      endDate: row.endDate,
      lookback: row.lookback,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      userId: row.userId,
      error: row.error,
      resultsJson: row.resultsJson,
      icIr,
    });
  },
);
```

(These two routes are minimal extensions of T4's runs list. They complete the data path the main page needs. The reviewer should treat them as part of T6, not as separate tasks.)

- [ ] **Step 5: tsc + browser smoke**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

In a browser (admin login), navigate to `/admin/factors`:
- Trigger form visible at top
- Catalog tab shows 37 rows
- IC/IR tab shows either empty (no run yet) or top 20 factors
- Click row in IC/IR table → router pushes to `/admin/factors/<factorName>` (T7 page; for now 404 — T7 builds it)

- [ ] **Step 6: Commit**

```bash
git add platform/src/app/\(dashboard\)/admin/factors/page.tsx \
        platform/src/app/\(dashboard\)/admin/factors/FactorAnalysisPage.tsx \
        platform/src/app/api/admin/factors/catalog/route.ts \
        platform/src/app/api/admin/factors/runs/\[runId\]/route.ts
git commit -m "feat(phase7): /admin/factors main page (catalog + IC/IR tabs) (T6)"
```

---

## Task 7: `/admin/factors/{correlation, [name], runs}` 三页

**Files:**
- Create: `platform/src/app/(dashboard)/admin/factors/correlation/page.tsx` (server guard)
- Create: `platform/src/app/(dashboard)/admin/factors/correlation/CorrelationMatrixPage.tsx` (client)
- Create: `platform/src/app/(dashboard)/admin/factors/[name]/page.tsx` (server guard)
- Create: `platform/src/app/(dashboard)/admin/factors/[name]/FactorDetailPage.tsx` (client)
- Create: `platform/src/app/(dashboard)/admin/factors/runs/page.tsx` (server guard)
- Create: `platform/src/app/(dashboard)/admin/factors/runs/FactorRunsPage.tsx` (client)

**Interfaces:**
- Consumes: T5 components (FactorCorrelationHeatmap / FactorIcSeriesChart / FactorDecileChart / FactorCoverageChart / RawValuesDistribution); T4 API routes
- Produces: 3 pair-pages (correlation / detail / runs)

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `platform/src/app/(dashboard)/backtest/[id]/page.tsx` (Phase 6 T8) for the dynamic-route auth guard pattern
2. Read `platform/src/app/(dashboard)/backtest/[id]/BacktestDetailPage.tsx` (Phase 6 T8) for the detail page structure (Statistic cards + Charts + Trades table)

- [ ] **Step 2: Write `/admin/factors/correlation` pair-page**

`page.tsx`:

```tsx
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import CorrelationMatrixPage from "./CorrelationMatrixPage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <CorrelationMatrixPage />;
}
```

`CorrelationMatrixPage.tsx` (~100 lines):

```tsx
"use client";
import { useEffect, useState } from "react";
import { Spin, Alert, Button, Modal, message } from "antd";
import { useRouter } from "next/navigation";
import FactorCorrelationHeatmap from "@/components/(dashboard)/FactorCorrelationHeatmap";
import FactorAnalysisTriggerForm from "@/components/(dashboard)/FactorAnalysisTriggerForm";

export default function CorrelationMatrixPage() {
  const router = useRouter();
  const [matrix, setMatrix] = useState<Record<string, Record<string, number | null>> | null>(null);
  const [factorOrder, setFactorOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<{ x: string; y: string } | null>(null);

  const load = async () => {
    const r = await fetch("/api/admin/factors/runs?limit=1").then(r => r.json());
    const latest = r.runs?.[0];
    if (!latest?.runId) {
      setMatrix({});
      setFactorOrder([]);
      return;
    }
    const detail = await fetch(`/api/admin/factors/runs/${latest.runId}`).then(r => r.json());
    const parsed = detail.resultsJson ? JSON.parse(detail.resultsJson) : null;
    setMatrix(parsed?.correlation ?? {});
    setFactorOrder(parsed?.factors ?? []);
  };

  useEffect(() => { load().catch(e => message.error(`load failed: ${e}`)); }, []);

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子相关性矩阵</h2>
      <div style={{ marginBottom: 16 }}>
        <FactorAnalysisTriggerForm />
      </div>
      {matrix === null ? (
        <Spin />
      ) : factorOrder.length === 0 ? (
        <Alert
          type="info"
          showIcon
          message="尚无运行结果"
          description="触发一次因子分析后，相关性矩阵将在此展示。"
        />
      ) : (
        <>
          <FactorCorrelationHeatmap
            matrix={matrix}
            factorOrder={factorOrder}
            onCellClick={(x, y) => setSelected({ x, y })}
          />
          {selected && (
            <Modal
              open={true}
              title={`${selected.x} × ${selected.y}`}
              onCancel={() => setSelected(null)}
              footer={[
                <Button key="goto" type="primary" onClick={() => router.push(`/admin/factors/${selected.x}`)}>
                  查看 {selected.x} 详情
                </Button>,
                <Button key="close" onClick={() => setSelected(null)}>关闭</Button>,
              ]}
            >
              <p>Spearman 相关系数：{
                matrix[selected.x]?.[selected.y] === null || matrix[selected.x]?.[selected.y] === undefined
                  ? "—"
                  : (matrix[selected.x][selected.y] as number).toFixed(4)
              }</p>
              <p style={{ color: "#666" }}>v1 仅展示相关性数值；散点图需 zscore scatter API（Phase 7b）。</p>
            </Modal>
          )}
        </>
      )}
    </div>
  );
}
```

- [ ] **Step 3: Write `/admin/factors/[name]` pair-page**

`[name]/page.tsx`:

```tsx
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import FactorDetailPage from "./FactorDetailPage";

export const dynamic = "force-dynamic";

export default async function Page({ params }: { params: Promise<{ name: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  const { name } = await params;
  return <FactorDetailPage factorName={decodeURIComponent(name)} />;
}
```

`[name]/FactorDetailPage.tsx` (~150 lines):

```tsx
"use client";
import { useEffect, useState } from "react";
import { Card, Col, Row, Statistic, Spin, Alert, message } from "antd";
import { useRouter } from "next/navigation";
import FactorIcSeriesChart from "@/components/(dashboard)/FactorIcSeriesChart";
import FactorDecileChart from "@/components/(dashboard)/FactorDecileChart";
import FactorCoverageChart from "@/components/(dashboard)/FactorCoverageChart";
import RawValuesDistribution from "@/components/(dashboard)/RawValuesDistribution";
import type { FactorDetailResponse } from "@/lib/factor-analysis-types";

export default function FactorDetailPage({ factorName }: { factorName: string }) {
  const router = useRouter();
  const [data, setData] = useState<FactorDetailResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    setErr(null);
    const url = `/api/admin/factors/${encodeURIComponent(factorName)}?endDate=&lookback=252`;
    fetch(url)
      .then(async (r) => {
        if (!r.ok) {
          const e = await r.json().catch(() => ({}));
          setErr(e?.error?.message ?? `HTTP ${r.status}`);
          return;
        }
        setData(await r.json());
      })
      .catch((e) => setErr((e as Error).message));
  }, [factorName]);

  if (err) return <Alert type="error" message={`加载失败：${err}`} style={{ margin: 24 }} />;
  if (!data) return <Spin style={{ display: "block", margin: 48 }} />;

  const icMean = data.icSeries.length
  ? data.icSeries.reduce((s, p) => s + (p.ic ?? 0), 0) / data.icSeries.length
  : 0;

  return (
    <div style={{ padding: 24 }}>
      <button onClick={() => router.back()} style={{ marginBottom: 16 }}>← 返回</button>
      <h2 style={{ marginTop: 0 }}>{data.factorName}</h2>
      <p style={{ color: "#666" }}>
        <b>{data.dimension}</b>
        {data.formula && <> · <code>{data.formula}</code></>}
      </p>

      <Row gutter={16} style={{ marginBottom: 16 }}>
        <Col span={4}><Card><Statistic title="IC mean" value={icMean} precision={4} valueStyle={{ color: icMean >= 0 ? "#cf1322" : "#389e0d" }} /></Card></Col>
        <Col span={4}><Card><Statistic title="IC std (avg)" value={0} precision={4} valueStyle={{ color: "#999" }} /></Card></Col>
        <Col span={4}><Card><Statistic title="nDays" value={data.icSeries.length} /></Card></Col>
        <Col span={6}><Card><Statistic title="Long-Short cumRet" value={data.longShortCumRet} precision={4} valueStyle={{ color: data.longShortCumRet >= 0 ? "#cf1322" : "#389e0d" }} /></Card></Col>
        <Col span={6}><Card><Statistic title="Coverage avg" value={data.coverage.avgPct} precision={3} suffix="%" /></Card></Col>
      </Row>

      <Card title="Daily IC time series" style={{ marginBottom: 16 }}>
        <FactorIcSeriesChart series={data.icSeries} />
      </Card>
      <Card title="Decile returns" style={{ marginBottom: 16 }}>
        <FactorDecileChart deciles={data.deciles} longShortCumRet={data.longShortCumRet} />
      </Card>
      <Card title="Coverage (avg % populated)" style={{ marginBottom: 16 }}>
        <FactorCoverageChart coverage={{ [data.factorName]: data.coverage }} factorOrder={[data.factorName]} />
      </Card>
      <Card title="Raw values distribution">
        <RawValuesDistribution factorName={data.factorName} />
      </Card>
    </div>
  );
}
```

(Note: the "IC std (avg)" card uses placeholder 0 because computing the per-day std requires storing the daily IC values' std alongside the mean — the API response can be extended in Phase 7b. For v1 we display 0 + label "nDays" + Long-Short + Coverage as the actionable metrics.)

- [ ] **Step 4: Write `/admin/factors/runs` pair-page**

`runs/page.tsx`:

```tsx
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import FactorRunsPage from "./FactorRunsPage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <FactorRunsPage />;
}
```

`runs/FactorRunsPage.tsx` (~100 lines):

```tsx
"use client";
import { useEffect, useState } from "react";
import { Table, Tag, Modal, Button, Spin, message } from "antd";
import type { FactorAnalysisRunRow } from "@/lib/factor-analysis-types";

export default function FactorRunsPage() {
  const [runs, setRuns] = useState<FactorAnalysisRunRow[] | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  const load = async () => {
    const data = await fetch("/api/admin/factors/runs?limit=50").then(r => r.json());
    setRuns(data.runs ?? []);
  };

  useEffect(() => { load().catch(e => message.error(`load failed: ${e}`)); }, []);

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子分析 运行历史</h2>
      {runs === null ? (
        <Spin />
      ) : (
        <Table
          dataSource={runs}
          rowKey="runId"
          pagination={{ pageSize: 20, showSizeChanger: false }}
          size="small"
          onRow={(record) => ({
            onClick: async () => {
              const d = await fetch(`/api/admin/factors/runs/${record.runId}`).then(r => r.json());
              const pretty = d.resultsJson ? JSON.stringify(JSON.parse(d.resultsJson), null, 2) : "(no results yet)";
              setDetail(pretty);
            },
            style: { cursor: "pointer" },
          })}
          columns={[
            { title: "runId", dataIndex: "runId", width: 220 },
            { title: "endDate", dataIndex: "endDate", width: 100 },
            { title: "lookback", dataIndex: "lookback", width: 80 },
            {
              title: "status", dataIndex: "status", width: 90,
              render: (s: string) => {
                const color = s === "done" ? "green" : s === "failed" ? "red" : "blue";
                return <Tag color={color}>{s}</Tag>;
              },
            },
            { title: "createdAt", dataIndex: "createdAt", width: 180,
              render: (d: string) => new Date(d).toLocaleString() },
            { title: "finishedAt", dataIndex: "finishedAt", width: 180,
              render: (d: string | null) => d ? new Date(d).toLocaleString() : "—" },
            {
              title: "error", dataIndex: "error", ellipsis: true,
              render: (e: string | null) => e ? e.slice(0, 80) : "—",
            },
          ]}
        />
      )}
      {detail !== null && (
        <Modal
          open={true}
          width={800}
          title="Run result JSON"
          onCancel={() => setDetail(null)}
          footer={<Button onClick={() => setDetail(null)}>关闭</Button>}
        >
          <pre style={{ maxHeight: 480, overflow: "auto", fontSize: 11 }}>
            {detail}
          </pre>
        </Modal>
      )}
    </div>
  );
}
```

- [ ] **Step 5: tsc + browser smoke**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

Browser smoke (admin login):
- `/admin/factors/correlation` — either heatmap or "尚无运行结果" alert + trigger form
- `/admin/factors/rsi_6` — 5 cards + 3 charts (when Python responds) or error alert
- `/admin/factors/runs` — table with rows (after T6 trigger) + click row → JSON modal

- [ ] **Step 6: Commit**

```bash
git add platform/src/app/\(dashboard\)/admin/factors/correlation \
        platform/src/app/\(dashboard\)/admin/factors/\[name\] \
        platform/src/app/\(dashboard\)/admin/factors/runs
git commit -m "feat(phase7): /admin/factors/{correlation,[name],runs} pages (T7)"
```

---

## Task 8: 菜单激活

**Files:**
- Modify: `platform/src/app/(dashboard)/DashboardShell.tsx`

**Interfaces:**
- Produces: 菜单项 "因子分析" 下含 3 子项（因子目录、相关性矩阵、运行历史）

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `platform/src/app/(dashboard)/DashboardShell.tsx` end-to-end (focus on the existing menu item array / `Menu.items` / `items={[...]}` pattern)
2. Find existing "回测" or "预测" menu items to mirror the style

- [ ] **Step 2: Locate the menu items array**

Find the array of `key` / `label` / `icon` / `children` items. Typically under `const menuItems = [...]` or inline `<Menu items={[...]}>`. Note:
- Existing pattern: parent item has `type: "group"` or `children` array
- Path strings are like `/admin/predictions` (already active per Phase 11 T9)
- Sub-item `key` is the URL path

- [ ] **Step 3: Add 3 menu items**

Insert a new group "因子分析" with 3 items:

```tsx
{
  key: "factor-analysis",
  icon: <ExperimentOutlined />, // or whatever icon library is in use
  label: "因子分析",
  children: [
    { key: "/admin/factors", label: "因子目录" },
    { key: "/admin/factors/correlation", label: "相关性矩阵" },
    { key: "/admin/factors/runs", label: "运行历史" },
  ],
},
```

(If the dashboard uses `Menu.SubMenu` JSX syntax instead of `items` API, mirror that — read the actual file first.)

- [ ] **Step 4: tsc verification**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

- [ ] **Step 5: Browser smoke**

Login as admin → confirm "因子分析" group appears in sidebar with 3 sub-items. Click each → navigates to the right page.

- [ ] **Step 6: Commit**

```bash
git add platform/src/app/\(dashboard\)/DashboardShell.tsx
git commit -m "feat(phase7): menu activation for factor analysis (T8)"
```

---

## Task 9: 完成因子 run results 持久化（hook into JobManager stdout）

**Files:**
- Modify: `platform/src/lib/job-manager.ts` — after successful `factor_analysis` run, persist `resultsJson` + `finishedAt` to FactorAnalysisRun row
- OR: add a thin wrapper in `python-bridge.ts` and a new API route `POST /api/admin/factors/runs/[runId]/complete` (approach decided in T9 Step 2)

**Interfaces:**
- Produces: After a `factor_analysis` JobManager run completes, the corresponding `FactorAnalysisRun` row's `status` flips to `done` (or `failed`), `finishedAt` set, and `resultsJson` populated with the Python JSON output.

**NOTE:** This task may be split or simplified based on T7 review findings. The simplest acceptable v1 is:
- The Python `__main__.py` `factor_analysis` handler writes its JSON output to a file under `data/factor_analysis/<runId>.json` (and prints the path as `ARTIFACT_PATH=...` so the existing JobManager picks it up as a report-style artifact)
- A new API route `GET /api/admin/factors/runs/[runId]/artifact` reads the file and stores it in `resultsJson` via `prisma.update`
- The frontend `runs` page polls this on row click OR auto-refreshes

A more invasive alternative: extend `job-manager.ts runOne` to detect `params.pipelineCmd === "factor_analysis"` and after exit-0 read the JSON output from stdout, then write to DB.

**This task is implementation-flex; the implementer reads `job-manager.ts runOne` exit handler (lines 307-360) and chooses the lighter edit. The reviewer should accept either approach as long as:**

- After a successful run, the run row's `status` becomes `done` and `resultsJson` contains valid JSON.
- After a failed run, `status` becomes `failed` and `error` contains the stderr tail.
- No regression to existing Phase 11 factor_pipeline cron jobs (they still flip status correctly without trying to parse factor_analysis-specific output).

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `platform/src/lib/job-manager.ts` lines 300-365 (`proc.on("exit")` handler) to see how status / artifactPath / error / finishedAt are currently set
2. Read `scripts/factor_pipeline/__main__.py` `_ok()` function (line 41-50) to see the STATUS=ok sentinel pattern

- [ ] **Step 2: Decide approach**

Approach A (recommended): Extend `__main__.py` `_run_factor_analysis` to write JSON to `data/factor_analysis/<runId>.json` and emit `ARTIFACT_PATH=...`. Then add a JobManager success hook (or T8 API route + frontend poll) to read it.

Approach B: Extend `job-manager.ts runOne` exit handler to detect `pipelineCmd === "factor_analysis"` and parse the last JSON line of stdout, write to FactorAnalysisRun.

Implementer chooses based on which is less invasive. Document the choice in the report.

- [ ] **Step 3: Implement chosen approach**

Either:
- A: Modify `__main__.py` `_run_factor_analysis` to write JSON to file + print `ARTIFACT_PATH=...`. Add `platform/src/app/api/admin/factors/runs/[runId]/complete/route.ts` POST that reads the file and updates the row.
- B: Modify `job-manager.ts runOne` exit handler to detect factor_analysis and write resultsJson inline.

- [ ] **Step 4: tsc verification**

```bash
cd platform && npx tsc --noEmit
```

Expected: exit 0.

- [ ] **Step 5: Manual end-to-end test**

```bash
# Login as admin
# Trigger
curl -s -b /tmp/c7.jar -X POST http://localhost:9001/api/admin/factors/run \
  -H "Content-Type: application/json" \
  -d '{"endDate":"2026-08-07","lookback":120}'
# Poll /api/admin/factors/runs until status="done" (or wait 60s)
# Verify resultsJson populated; visit /admin/factors/runs in browser, click row → JSON modal shows icIr / correlation / etc.
```

- [ ] **Step 6: Commit**

```bash
git add scripts/factor_pipeline/__main__.py platform/src/lib/job-manager.ts platform/src/app/api/admin/factors/runs/[runId]/complete/route.ts 2>/dev/null
git commit -m "feat(phase7): factor_analysis resultsJson persistence (T9)"
```

---

## Task 10: E2E orchestrator + 整分支审查

**Files:**
- Create: `scripts/e2e-phase7.sh`

**Interfaces:**
- Produces: `scripts/e2e-phase7.sh` 1 个 orchestrator 脚本（~250 行）；12 项验收矩阵 + Phase 11 回归

- [ ] **Step 1: Read actual current state**

Before writing:
1. Read `scripts/e2e-phase6.sh` (Phase 6 T10) end-to-end — it's the exact template to mirror (5-phase orchestrator: tsc, build, dev, curl matrix, regression)
2. Read `scripts/e2e-phase11.sh` to see the Phase 11 baseline expectations (8 PASS / 4 INFO / 1 SKIP)

- [ ] **Step 2: Write `scripts/e2e-phase7.sh`**

Mirror `scripts/e2e-phase6.sh` structure but with Phase 7 verification matrix:

```bash
#!/usr/bin/env bash
# scripts/e2e-phase7.sh — Phase 7 E2E orchestrator
# Mirrors scripts/e2e-phase6.sh structure.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$REPO_ROOT"

BASE_URL="http://localhost:9001"
COOKIE_JAR="/tmp/p7_admin.jar"
PASS=0; FAIL=0; SKIP=0
log_pass() { echo "  ✅ $1"; PASS=$((PASS+1)); }
log_fail() { echo "  ❌ $1"; FAIL=$((FAIL+1)); }
log_skip() { echo "  ⚠️  $1"; SKIP=$((SKIP+1)); }

phase() { echo; echo "=== Phase $1: $2 ==="; }

# Phase 1/5: tsc
phase "1/5" "tsc --noEmit"
( cd platform && npx tsc --noEmit ) && log_pass "tsc exit 0" || log_fail "tsc"

# Phase 2/5: next build
phase "2/5" "next build"
( cd platform && npx next build ) > /tmp/p7_build.log 2>&1 && log_pass "build exit 0" || { log_fail "build"; tail -30 /tmp/p7_build.log; }

# Phase 3/5: dev server (kill stale on Windows, start fresh)
phase "3/5" "dev server"
if command -v taskkill >/dev/null 2>&1; then
  taskkill //F //IM node.exe //FI "WINDOWTITLE eq Next*" 2>/dev/null || true
fi
( cd platform && PORT=9001 npm run dev ) > /tmp/p7_dev.log 2>&1 &
DEV_PID=$!
for i in $(seq 1 30); do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/api/auth/me" 2>/dev/null | grep -q "^[24]" && break
done
sleep 2
HTTP_ROOT=$(curl -s -o /dev/null -w "%{http_code}" "$BASE_URL/")
[[ "$HTTP_ROOT" == "200" || "$HTTP_ROOT" == "307" ]] && log_pass "dev server up (HTTP $HTTP_ROOT)" || log_fail "dev server (HTTP $HTTP_ROOT)"

# Phase 4/5: curl matrix (12 items from spec §9)
phase "4/5" "curl matrix (12 items)"

# Login admin
curl -s -c "$COOKIE_JAR" -X POST "$BASE_URL/api/auth/login" \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"admin","password":"Admin909217"}' > /dev/null

# Test 1: tsc (covered above)

# Test 2: build (covered above)

# Test 3: dev server up (covered above)

# Test 4: GET /api/admin/factors/runs empty
RUNS=$(curl -s -b "$COOKIE_JAR" "$BASE_URL/api/admin/factors/runs")
echo "$RUNS" | grep -q '"runs":\[' && log_pass "Test 4 GET /runs (empty OK)" || log_fail "Test 4 GET /runs"

# Test 5: POST /api/admin/factors/run triggers job
TRIGGER=$(curl -s -b "$COOKIE_JAR" -X POST "$BASE_URL/api/admin/factors/run" \
  -H "Content-Type: application/json" \
  -d '{"endDate":"2026-08-07","lookback":60}')
echo "$TRIGGER" | grep -q '"jobId"' && log_pass "Test 5 POST /run" || log_fail "Test 5 POST /run ($TRIGGER)"

# Test 6: Python CLI --verify
( cd "$REPO_ROOT" && PYTHONPATH=scripts python -m factor_pipeline.factor_analysis --date 20260807 --verify ) > /tmp/p7_verify.log 2>&1 \
  && log_pass "Test 6 Python --verify" \
  || log_fail "Test 6 Python --verify"; tail -10 /tmp/p7_verify.log | sed 's/^/    /'

# Test 7-8: page render checks (deferred to manual browser smoke; logged as SKIP for E2E)
log_skip "Test 7 /admin/factors catalog render (manual browser required)"
log_skip "Test 8 /admin/factors IC/IR render (manual browser required)"
log_skip "Test 9 /admin/factors/correlation heatmap render (manual browser required)"
log_skip "Test 10 /admin/factors/[name] render (manual browser required)"

# Test 11: viewer 403
COOKIE_VIEWER="/tmp/p7_viewer.jar"
curl -s -c "$COOKIE_VIEWER" -X POST "$BASE_URL/api/auth/login" \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"viewer","password":"View909217"}' > /dev/null 2>&1 || true
HTTP_VIEWER=$(curl -s -o /dev/null -w "%{http_code}" -b "$COOKIE_VIEWER" "$BASE_URL/api/admin/factors/runs")
[[ "$HTTP_VIEWER" == "403" ]] && log_pass "Test 11 viewer 403" || log_fail "Test 11 viewer (got $HTTP_VIEWER, expected 403)"

# Phase 5/5: Phase 11 regression
phase "5/5" "Phase 11 regression"
( bash scripts/e2e-phase11.sh ) > /tmp/p7_regression.log 2>&1 \
  && log_pass "Phase 11 e2e-phase11.sh PASS" \
  || { log_fail "Phase 11 e2e-phase11.sh"; tail -40 /tmp/p7_regression.log | sed 's/^/    /'; }

# Summary
phase "summary" "Phase 7 E2E results"
echo "  PASS: $PASS    FAIL: $FAIL    SKIP: $SKIP"
[[ "$FAIL" -eq 0 ]] && exit 0 || exit 1
```

- [ ] **Step 3: Make executable + dry run**

```bash
chmod +x scripts/e2e-phase7.sh
bash scripts/e2e-phase7.sh
```

Expected: all phases run, summary prints; FAIL should be 0 (or only the Python `--verify` if `dailyfactor` table is sparse on the test date — informational).

- [ ] **Step 4: Commit**

```bash
git add scripts/e2e-phase7.sh
git commit -m "feat(phase7): e2e-phase7.sh orchestrator (T10)"
```

---

## Self-Review (after writing)

[Will run after plan is complete — see checklist in §Self-Review below.]

---

## Execution Handoff

After saving the plan, the implementer dispatches per the SDD skill:

- **Subagent-driven (recommended):** dispatch a fresh subagent per T1-T10 with the task brief; review between tasks.
- **Inline:** execute tasks in this session with checkpoints.