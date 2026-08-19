# Phase 7 — 因子分析产品页 设计规范

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 admin 提供 5 个因子分析产品视图（catalog、IC/IR 排名、相关性矩阵、单因子详情、运行历史），把 Phase 11 已建好的因子数据层（37 因子、`dailyfactor` zscore、`ic_ir.py` IC/IR 计算）从「脚本可算」升级到「页面可看」。

**Architecture:** 复用 Phase 11 已成的 Python 因子流水线（`ic_ir.py` 作为 library 调用，不修改）；新建 `factor_analysis.py` 补全 IC time series / 相关性矩阵 / decile 收益 / 覆盖率 4 个分析维度；新表 `FactorAnalysisRun` 存运行快照；JobManager 走 GC-11 既有 `factor_pipeline` + `pipelineCmd="factor_analysis"` 注入点；3 admin Node API + 5 前端页 + 6 组件；权限复用 `report:config`（不新增 perm）。

**Tech Stack:** 复用 Phase 11（Python pandas + scipy + pymysql + scikit-learn + LightGBM）；Node 端 Next.js 15 + Prisma + Ant Design 5 + ECharts（`echarts-for-react` 已在 Phase 8 引入）；无新依赖。

---

## 背景

Phase 11 在脚本层完成了因子流水线（T1-T7：39→37 因子 catalog、`dailyfactor` per-stock rolling zscore、`ic_ir.py` IC/IR 计算、LightGBM 3-class 模型、超短线回测、JobManager 8 cron 注入）。T8 写了 7 个 Node API，T9 写了 5 个前端页（`/predictions` + `/admin/predictions` + 详情 + admin overview + admin operations）。

但 T9 的前端页**只暴露了「预测结果」**，没暴露「因子本身」的研究工具：
- 无 factor catalog 浏览页
- 无 IC/IR 排名表（虽然 `ic_ir.py` 能算）
- 无 factor 相关性矩阵（multicollinearity 是回测 / 模型的常见雷区）
- 无 IC time series（无法看出 IC 稳定性）
- 无 decile 收益（无法验证因子单调性）
- 无 factor coverage（无法看出哪些因子数据稀疏）

这导致：调因子、调权重、判断模型是否过拟合某个因子——目前必须 ssh 到服务器跑 Python 脚本。Phase 7 把这层迁到浏览器。

---

## Global Constraints

- **GC-13 不修改 Phase 11 已成 Python**：直接 `from factor_pipeline.ic_ir import compute_factor_icir` 调用，不修改 `ic_ir.py` 任何一行。
- **GC-14 仅追加新表**：新建 `FactorAnalysisRun`，不动 `factorcatalog` / `dailyfactor` / `prediction` 等任何既有表。
- **GC-15 沿用 GC-11 注入点**：JobManager 仍走 `taskName="report"` + `params.type="factor_pipeline"` + `pipelineCmd="factor_analysis"`，不引入新 taskName。
- **GC-16 权限沿用**：admin 操作需 `report:config`；**不**新增权限码。Phase 7 仅 admin 可见。
- **GC-17 不破坏既有路由**：Phase 6/10b/11 路由不动；E2E 基线保留。
- **GC-18 Python CLI 风格沿用 ic_ir.py**：argparse + `--date` / `--lookback` / `--verify`，日期归一化 `YYYYMMDD` / `YYYY-MM-DD` 双兼容。
- **GC-19 单次分析 ≤ 90s**：相关性矩阵 + decile + IC series 一次跑完，控制 lookback 默认 252d，95% 情况下 < 60s；超时则 run 标记 failed 并持久化 stderr。

---

## §1 整体架构

```
┌─────────────────────────────────────────────────────────────────────────┐
│            Python 因子分析流水线 (Phase 7 新增)                          │
│                                                                         │
│  ┌────────────────────┐                                                  │
│  │ ic_ir.py (Phase 11)│ ── compute_factor_icir() ──┐                    │
│  │ 不修改，仅 import   │                              │                    │
│  └────────────────────┘                              │                    │
│                                                     ▼                    │
│  ┌──────────────────────────────────────────────────────────────────┐   │
│  │ factor_analysis.py (Phase 7 新增)                                  │   │
│  │  ┌──────────────────────┐  ┌──────────────────────────────┐     │   │
│  │  │ compute_correlation_ │  │ compute_daily_ic_series()    │     │   │
│  │  │ matrix(end, lookback)│  │   for each factor             │     │   │
│  │  └──────────┬───────────┘  └────────────┬─────────────────┘     │   │
│  │             │                            │                         │   │
│  │  ┌──────────▼───────────┐  ┌────────────▼─────────────────┐     │   │
│  │  │ compute_decile_      │  │ compute_factor_coverage()    │     │   │
│  │  │ returns(end, lkb, f) │  │   {factor: %stocks populated}│     │   │
│  │  └──────────┬───────────┘  └────────────┬─────────────────┘     │   │
│  │             │                            │                         │   │
│  │             ▼                            ▼                         │   │
│  │       ┌──────────────────────────────────────────────┐            │   │
│  │       │ run_factor_analysis(date, lookback) → dict   │            │   │
│  │       │   {icIr, correlation, coverage, runs}        │            │   │
│  │       └────────────────┬─────────────────────────────┘            │   │
│  └────────────────────────┼──────────────────────────────────────────┘   │
│                           ▼                                               │
│                 MySQL FactorAnalysisRun.resultsJson (TEXT)                 │
└─────────────────────────────────────────────────────────────────────────┘
                              ▲
                              │ JobManager.triggerManual("report", {
                              │   type: "factor_pipeline",
                              │   pipelineCmd: "factor_analysis",
                              │   endDate, lookback, userId
                              │ })
                              │
┌─────────────────────────────────────────────────────────────────────────┐
│ Next.js Admin UI (Phase 7 新增)                                          │
│                                                                         │
│  /admin/factors                   /admin/factors/correlation             │
│  ├─ Tab Catalog (37 行)          37×37 ECharts heatmap                  │
│  └─ Tab IC/IR Ranking (sortable) click cell → scatter                   │
│                                                                         │
│  /admin/factors/[name]            /admin/factors/runs                   │
│  ├─ daily IC line chart          Ant Table of past FactorAnalysisRun   │
│  ├─ decile top/bottom chart       (status / lookback / endDate)         │
│  ├─ coverage stat                row.onClick → 详情 (JSON viewer)       │
│  └─ raw values distribution                                              │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## §2 数据层

### §2.1 新增表 `FactorAnalysisRun`

```prisma
model FactorAnalysisRun {
  runId       String   @id           // "fa_<ts>_<hash>"
  endDate     String                   // YYYYMMDD
  lookback    Int                      // calendar days
  status      String                   // 'running' | 'done' | 'failed'
  resultsJson String?                  // TEXT, run output JSON
  error       String?                  // stderr / traceback (truncate 4000)
  userId      Int?                     // who triggered (admin id)
  createdAt   DateTime @default(now()) // project convention (User/BacktestRun/Session)
  finishedAt  DateTime?

  @@index([createdAt])
  @@index([status])
}
```

注：沿用项目惯例 `createdAt`（`User` / `BacktestRun` / `Session` / `UserWatchlist` 均如此）；列表页排序 `orderBy: { createdAt: "desc" }`。

### §2.2 既有表（不动）

`factorcatalog`（37 enabled factors）、`dailyfactor`（per-stock per-day zscore）、`prediction`（3-class T+1 输出）、`User` / `Role` / `Permission` / `CollectionJob` 等 Phase 1-11 已有表全部只读。

---

## §3 Python 层

### §3.1 新建 `scripts/factor_pipeline/factor_analysis.py`

#### 3.1.1 函数签名

```python
from __future__ import annotations
import logging
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import spearmanr

from factor_pipeline.db import query
from factor_pipeline.ic_ir import (
    compute_factor_icir, _norm_date, _strip_prefix,
    MIN_OBS_PER_DAY, MIN_DAYS_FOR_IR,
)

def compute_correlation_matrix(
    end_date: str, lookback: int = 252,
) -> pd.DataFrame:
    """Return 37×37 cross-factor Spearman corr of mean daily zscore.
    Cells are NaN if < 50 overlapping (date, factor) pairs."""

def compute_daily_ic_series(
    end_date: str, lookback: int = 252, factor_name: str = "",
) -> pd.Series:
    """Return pd.Series indexed by YYYYMMDD of daily IC for one factor.
    NaN if that day's universe < MIN_OBS_PER_DAY."""

def compute_decile_returns(
    end_date: str, lookback: int = 252, factor_name: str = "",
    n_deciles: int = 10,
) -> dict:
    """Return {decile: 1 → pd.Series of daily mean r[T+1], ...}.
    Long top / short bottom = decile[10] - decile[1] cumulative."""

def compute_factor_coverage(
    end_date: str, lookback: int = 60,
) -> dict[str, dict]:
    """Return {factorName: {avgPct, minPct, maxPct, daysObserved}}."""

def run_factor_analysis(
    end_date: str, lookback: int = 252,
) -> dict:
    """Orchestrator: calls all 4 above, builds JSON-serialisable dict.
    Returns {icIr: DataFrame.to_dict, correlation: ..., deciles: {...},
             coverage: ..., computedAt, endDate, lookback}."""

def _verify_correlation(date: str = "20260807") -> None:
    """Manual cross-check vs pd.DataFrame.corr(method='spearman')."""

def main() -> None:
    """argparse CLI: --date, --lookback, --verify, --output (- for stdout)."""
```

#### 3.1.2 CLI 行为

- `--date 2026-08-07` 或 `20260807` 都接受（复用 `ic_ir._norm_date`）
- `--lookback 252`（默认）
- `--verify` 跑 `_verify_correlation` 后退出
- 默认打印 `icIr` DataFrame；`--output /path/to/out.json` 写完整 dict

### §3.2 不修改的文件

- `scripts/factor_pipeline/ic_ir.py`（**禁止改动**——已被 Phase 11 T5 R1 / T6 评审锁定）
- `scripts/factor_pipeline/compute_factors.py`
- `scripts/factor_pipeline/db.py`
- `scripts/factor_pipeline/__main__.py`（已通过 `pipelineCmd` 分发，加 `factor_analysis` 分支即可）

### §3.3 `__main__.py` 新增分支

```python
elif pipeline_cmd == "factor_analysis":
    from factor_pipeline.factor_analysis import run_factor_analysis, _verify_correlation
    if "--verify" in argv:
        _verify_correlation()
    df_dict = run_factor_analysis(date, lookback)
    # 输出 JSON 到 stdout，Node JobManager 解析并写入 FactorAnalysisRun.resultsJson
    print(json.dumps(df_dict, ensure_ascii=False, default=str))
```

### §3.4 与 `compute_factor_icir` 复用

`compute_factor_icir` 已返回 `{factorName, icMean, icStd, ir, nDays}`；`run_factor_analysis` 第一步就是 `df_icir = compute_factor_icir(date, lookback).to_dict(orient="records")`。

---

## §4 JobManager 集成（GC-11 注入点）

### §4.1 既有模式（Phase 11 T7）

`JobManager.start("report", params={type:"factor_pipeline", pipelineCmd:"...", ...})` 在 `job-manager.ts` 已识别：
- `MAX_ERR_LEN=180` 截断错误
- `rescheduleIfCron` 携带 params
- `buildCommand` 分支到 `python -m factor_pipeline --pipeline-cmd <cmd> --date <d> --lookback <l>`
- `success` predicate 加 `isFactorPipeline`
- `PYTHONPATH` 环境变量

Phase 7 **不动以上任何一处**，仅在 `__main__.py` 加 `factor_analysis` 分支（§3.3）。

### §4.2 新增 cron 表达式

不新增 cron（Phase 11 已配 8 个；admin 触发即可）。若需周自动跑，加一条 `0 18 * * 0` Asia/Shanghai，但属 stretch goal，**不在 Phase 7 scope**。

### §4.3 触发路径

```
admin 浏览器 POST /api/admin/factors/run {endDate, lookback}
  → requirePermission("report:config")
  → JobManager.triggerManual("report", {
       type: "factor_pipeline",
       pipelineCmd: "factor_analysis",
       endDate, lookback,
       userId: session.id
     })
  → 201 {jobId}
  → admin 跳 /jobs/<jobId> 看进度
  → 完成后 /admin/factors 列表自动反映新 run
```

---

## §5 Node API

### §5.1 新增 3 路由

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/admin/factors/runs` | `report:config` | 分页列 `FactorAnalysisRun` |
| POST | `/api/admin/factors/run` | `report:config` | 触发 run，返回 `{jobId}` |
| GET | `/api/admin/factors/[name]` | `report:config` | 单因子详情（调 `factor_analysis.compute_daily_ic_series` + `compute_decile_returns` + `compute_factor_coverage`，实时算；不依赖 runId；与 Phase 11 T8 per-stock factor 路由同模式） |

### §5.2 DTO 文件

`platform/src/lib/factor-analysis-types.ts`（约 80 行，纯 types）：

```ts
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
  startedAt: string;   // alias for createdAt in API DTO; DB field is createdAt
  finishedAt: string | null;
  userId: number | null;
  error: string | null;
}

export interface FactorAnalysisRunDetail extends FactorAnalysisRunRow {
  resultsJson: string | null;       // 原始 JSON，admin 前端 JSON viewer 展示
}

export interface FactorAnalysisListResponse {
  runs: FactorAnalysisRunRow[];
  pagination: { page: number; pageSize: number; total: number };
}

export interface FactorAnalysisTriggerResponse {
  jobId: number;
  status: string;
}

export interface FactorDetailResponse {
  factorName: string;
  dimension: string;
  formula: string | null;
  icSeries: { date: string; ic: number }[];     // daily IC time series
  deciles: { decile: number; meanDailyRet: number; cumRet: number }[];  // 10 行
  longShortCumRet: number;                       // decile 10 - decile 1 cumulative
  coverage: { avgPct: number; minPct: number; maxPct: number; daysObserved: number };
  endDate: string;
  lookback: number;
}
```

### §5.3 路由详细契约

#### `GET /api/admin/factors/runs`

Query: `?limit=20&page=1`（默认 20/1，clamp limit ≤ 100, page ≥ 1）

逻辑：
- `prisma.factorAnalysisRun.findMany({ orderBy: { createdAt: "desc" }, skip, take })`
- `prisma.factorAnalysisRun.count()` 算 total
- 返回 `BacktestListResponse` 同模式（但用 `FactorAnalysisListResponse`）

错误：
- 401 无 session
- 403 无 `report:config`（沿用 `requirePermission`）
- 500 internal（被 `apiHandler` 包成结构化 500）

#### `POST /api/admin/factors/run`

Body: `{ endDate: "2026-08-07", lookback: 252 }`

逻辑：
1. `requirePermission("report:config")`
2. 校验 `endDate` 8 位数字 + `lookback` ∈ [20, 730]
3. `getCurrentUser()` 拿 `session.id`
4. 调 `JobManager.triggerManual("report", { type:"factor_pipeline", pipelineCmd:"factor_analysis", endDate, lookback, userId })`
5. 返回 201 `{ jobId, status: "running" }`

错误：
- 400 invalid date / out-of-range lookback
- 401 / 403 同上
- 503 JobManager 拒绝（罕见；返回 503）

#### `GET /api/admin/factors/[name]`

Query: `?endDate=2026-08-07&lookback=252`

逻辑：
1. `requirePermission("report:config")`
2. `name` 不能为空，`factorcatalog` 必须存在且 `enabled=1`；否则 404
3. 并行（Promise.all）调：
   - `factor_analysis.compute_daily_ic_series(endDate, lookback, name)`
   - `factor_analysis.compute_decile_returns(endDate, lookback, name)`
   - `factor_analysis.compute_factor_coverage(endDate)` 取单条
4. 计算 `longShortCumRet = deciles[9].cumRet - deciles[0].cumRet`
5. 返回 `FactorDetailResponse`

错误：
- 404 factor not found / disabled
- 400 invalid date / lookback
- 500 Python 脚本抛错（被 `apiHandler` 包）

### §5.4 Python ↔ Node 桥接

`platform/src/lib/python-bridge.ts`（约 60 行，新文件）：

```ts
import { spawn } from "child_process";

export async function runPythonAnalysis(
  args: string[],
  timeoutMs = 90000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.env.PYTHON_BIN ?? "python",
      ["-m", "factor_pipeline", ...args],
      {
        env: { ...process.env, PYTHONPATH: process.cwd() + "/scripts" },
        cwd: process.cwd(),
      }
    );
    let stdout = "", stderr = "";
    const timer = setTimeout(() => {
      proc.kill("SIGKILL");
      reject(new Error(`Python timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    proc.stdout.on("data", d => stdout += d);
    proc.stderr.on("data", d => stderr += d);
    proc.on("close", code => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`Python exit ${code}: ${stderr.slice(-500)}`));
    });
  });
}
```

（API 路由内部用法由 implementer 在 plan T5 详细化。）

---

## §6 前端

### §6.1 路由结构

```
platform/src/app/(dashboard)/admin/factors/
  page.tsx                              # server, 重定向到 /admin/factors (Tabs)
  FactorAnalysisPage.tsx               # client, Tabs: Catalog | IC/IR Ranking
  correlation/
    page.tsx                            # server
    CorrelationMatrixPage.tsx           # client
  [name]/
    page.tsx                            # server
    FactorDetailPage.tsx                # client
  runs/
    page.tsx                            # server
    FactorRunsPage.tsx                  # client
```

### §6.2 页面详细

#### §6.2.1 `/admin/factors` (catalog + IC/IR ranking)

`FactorAnalysisPage.tsx`（~150 行）：
- Ant Design `Tabs`：2 个 tab
- **Tab 1 — Catalog**：Ant `Table` 37 行 × {factorName, dimension, formula, source, enabled, createdAt}；按 factorName 排序；formula 列用 `<Tooltip>` 显示完整公式（不截断）
- **Tab 2 — IC/IR Ranking**：Ant `Table`；columns 可排序 (icMean / icStd / ir / nDays / |icMean|)；按 |icMean| 降序默认
- 顶部 `<FactorAnalysisTriggerForm />`：endDate (DatePicker 默认今天-1) + lookback (InputNumber 默认 252) + Submit；调 POST 触发后跳 `/jobs/<jobId>`
- 顶部"刷新"按钮 → 重拉

#### §6.2.2 `/admin/factors/correlation`

`CorrelationMatrixPage.tsx`（~120 行）：
- 默认展示**最新 done run** 的 `correlation` 矩阵；若没有 run 引导 admin 触发
- ECharts `heatmap`：x/y 轴 37 factor names，cell value = Spearman ρ，colorMap `[-1, 0, 1] → [red, white, blue]`
- 点击 cell → 弹 Modal 显示该 (factor_x, factor_y) 的 scatter 图（最近 lookback 天的 zscore scatter，限 2000 点）
- 顶部"重新计算"按钮 → 调 POST → 跳 `/jobs/<id>`

#### §6.2.3 `/admin/factors/[name]`

`FactorDetailPage.tsx`（~180 行）：
- 顶部 Statistic cards：IC mean / IR / nDays / long-short cumRet / coverage avg
- 主体三栏：
  - **Daily IC time series**：ECharts `line`，y 轴 [-1, 1]，x 轴日期
  - **Decile returns**：ECharts `line`，10 条 series（decile 1~10），top = 蓝渐变，bottom = 红渐变；标题叠加 longShortCumRet
  - **Coverage**：ECharts `bar`，过去 60 天每天 % stocks populated
- 底部 `<RawValuesDistribution>`（新增组件）：最近 1 天所有股票的 factor zscore 直方图（ECharts `bar`）

#### §6.2.4 `/admin/factors/runs`

`FactorRunsPage.tsx`（~100 行）：
- Ant `Table`：runId / endDate / lookback / status (Tag) / createdAt (显示别名 startedAt) / finishedAt / error (Tooltip 截 100 字符)
- row.onClick → Modal 展示 `resultsJson`（`<pre>` JSON.stringify(JSON.parse, null, 2)）
- 默认 20 行 / 页

### §6.3 新增组件

| 组件 | 行数 | 说明 |
|---|---|---|
| `FactorAnalysisTriggerForm` | ~80 | 同 BacktestTriggerForm 模式：DatePicker + InputNumber + Submit；POST 后跳 `/jobs/<id>` |
| `FactorCatalogTable` | ~60 | Ant Table，columns 见 §6.2.1 |
| `FactorIcIrTable` | ~50 | Ant Table，columns 见 §6.2.1，可排序 |
| `FactorCorrelationHeatmap` | ~70 | ECharts heatmap |
| `FactorIcSeriesChart` | ~40 | ECharts line |
| `FactorDecileChart` | ~50 | ECharts line 10 series |
| `FactorCoverageChart` | ~40 | ECharts bar |
| `RawValuesDistribution` | ~40 | ECharts bar histogram |

落点：`platform/src/components/(dashboard)/FactorAnalysis*.tsx`（8 文件）。

### §6.4 菜单激活

`platform/src/app/(dashboard)/DashboardShell.tsx` 在 "因子分析" 菜单下加 3 子项：
- `因子目录` → `/admin/factors`
- `相关性矩阵` → `/admin/factors/correlation`
- `运行历史` → `/admin/factors/runs`

（`[name]` 详情页不在菜单，从 `/admin/factors` IC/IR 表点行进入。）

---

## §7 权限

| 操作 | 权限 | 角色 |
|---|---|---|
| 读 `/admin/factors/*` | `report:config` | admin |
| 触发 POST `/api/admin/factors/run` | `report:config` | admin |

**无新权限码**。`report:config` 已存在（Phase 10b 引入，admin only）。

---

## §8 错误处理

| 情况 | HTTP | 响应 shape |
|---|---|---|
| 未登录 | 401 | `{ error: { code: "UNAUTHORIZED", message } }`（沿用 Phase 10c apiHandler） |
| 无 `report:config` | 403 | `{ error: { code: "FORBIDDEN", message } }` |
| invalid date / lookback | 400 | `{ error: { code: "BAD_REQUEST", message } }` |
| factor 不存在 / disabled | 404 | `{ error: { code: "NOT_FOUND", message } }` |
| Python 脚本抛错 | 500 | `{ error: { code: "INTERNAL", message: stderr[:500] } }` |
| Python 超时 90s | 500 | `{ error: { code: "TIMEOUT", message } }` |

Python 端错误捕获：CLI 用 `try/except` + `sys.exit(1)` + stderr 写 traceback；Node `apiHandler` 捕获后转 500。

---

## §9 验收（12 项）

| # | 项 | 期望 | 验证方式 |
|---|---|---|---|
| 1 | `npx tsc --noEmit` | exit 0 | bash |
| 2 | `npm run build` | exit 0 | bash |
| 3 | dev server 起 + 登录 admin | 200 | curl |
| 4 | GET /api/admin/factors/runs 空库 | 200 + `runs: []` | curl |
| 5 | POST /api/admin/factors/run 触发 | 201 + jobId | curl |
| 6 | Python CLI `--verify` | exit 0 + corr 匹配 | bash |
| 7 | `/admin/factors` 渲染 catalog | 37 行 | 浏览器 |
| 8 | `/admin/factors` 渲染 IC/IR ranking | ≥ 0 行（首次可能空） | 浏览器 |
| 9 | `/admin/factors/correlation` 渲染 | 37×37 heatmap | 浏览器 |
| 10 | `/admin/factors/[name]`（任一 enabled factor） | 4 chart + 1 statistic | 浏览器 |
| 11 | viewer 角色访问 `/admin/factors/*` | 403 | curl |
| 12 | Phase 11 回归 | 8 PASS / 4 INFO / 1 SKIP | `scripts/e2e-phase11.sh` |

---

## §10 风险与限制

1. **相关性矩阵计算成本**：37×37 = 1369 cell，每个 cell 是 60-252 天的 Spearman correlation。粗算 ~5-15s；若 lookback=730 可能 30s+。可接受（cron / 手动触发）。
2. **decile returns 单调性假设**：因子 IC 稳定时 decile 10 > decile 9 > ... > decile 1；若不单调（因子失效），前端需诚实显示，不掩盖。
3. **guba 因子覆盖率低**：Phase 11 T3 guba captcha blocked，部分日子的 guba 因子 NULL；coverage 视图会显示低 %。属已知 v1 限制。
4. **factor_catalog 与 dailyfactor 不一致**：若 admin 给 factorcatalog enabled=0 但 dailyfactor 仍有历史数据，`compute_factor_icir` 已正确跳过 disabled factors（Phase 11 T5 已处理）。
5. **Python 桥接超时**：lookback=730 时 correlation 计算可能 > 90s；前端提示 admin 减小 lookback 或重试。Phase 7 v1 不做 auto-retry。

---

## §11 实施任务清单（preview；plan 时细化）

1. **T1** — Prisma schema + migration：`FactorAnalysisRun` 表
2. **T2** — `factor_analysis.py` 库 + CLI + verify
3. **T3** — `__main__.py` 加 `factor_analysis` 分支
4. **T4** — `factor-analysis-types.ts` DTO + `python-bridge.ts`
5. **T5** — 3 Node API routes（runs list / trigger / detail）
6. **T6** — 8 组件（trigger form + catalog table + icir table + heatmap + ic series + decile + coverage + distribution）
7. **T7** — `/admin/factors` 主页（Tabs: catalog + icir）
8. **T8** — `/admin/factors/correlation` + `[name]` + `runs` 三页
9. **T9** — 菜单激活
10. **T10** — E2E + 12 项验收 + Phase 11 回归

预计 10 commits + 1 orchestrator；Phase 6 brief 教训适用（grep schema / grep 路由 import / grep Windows path）。

---

## §12 与既有 Phase 的关系

- 复用 `ic_ir.py`（Phase 11 T5）：import，不修改
- 复用 JobManager `factor_pipeline` 注入点（Phase 11 T7）：不动 job-manager.ts，仅在 `__main__.py` 加分支
- 复用 ECharts wrapper（Phase 8）：`dynamic(() => import("echarts-for-react"), { ssr: false })`
- 复用 apiHandler / requirePermission（Phase 10c）：3 路由均用 `apiHandler`
- 复用 Phase 6 `/admin/predictions/backtest` 触发模式：POST 后跳 `/jobs/<id>`
- 不动 Phase 10b/11 任何文件；E2E 12 项 + Phase 11 8 项均通过 = 不破回归

---

## §13 提交粒度预览

```
feat(phase7): FactorAnalysisRun schema (T1)
feat(phase7): factor_analysis.py library + CLI (T2)
feat(phase7): __main__.py factor_analysis branch (T3)
feat(phase7): factor-analysis-types + python-bridge (T4)
feat(phase7): 3 admin factor analysis API routes (T5)
feat(phase7): 8 factor analysis components (T6)
feat(phase7): /admin/factors main page (catalog + IC/IR) (T7)
feat(phase7): /admin/factors/{correlation,[name],runs} (T8)
feat(phase7): menu activation (T9)
feat(phase7): e2e-phase7.sh orchestrator (T10)
```

---

## §14 Open Questions（已锁）

- ✅ Admin-only（用户已选）
- ✅ 全 5 view（用户已选）
- ✅ 不新增 cron（手动触发 + 跳 /jobs/）
- ✅ 不新增权限码（复用 report:config）
- ✅ 不修改 ic_ir.py（仅 import）
- ✅ 新表 FactorAnalysisRun（Prisma add，不改既有表）

无遗留开放问题。