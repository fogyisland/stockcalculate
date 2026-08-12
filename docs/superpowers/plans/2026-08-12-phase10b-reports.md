# Phase 10b — 报告导出 (Scheduled Reports) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admin 配置 4 种定时报告 (个股 PDF / 选股 CSV+XLSX / 自选股 CSV / 市场摘要 PDF), 所有登录用户浏览与下载.

**Architecture:** 复用现有 `JobManager` (`platform/src/lib/job-manager.ts`) 调度与日志通路, 扩展 `TaskName` 加 `"report"`, Python 脚本 `scripts/generate_report.py` 渲染并写 `data/reports/<YYYY-MM>/<jobId>.<ext>`. `CollectionJob` 加 4 列 (`params Json?` / `artifactPath String?` / `artifactSize Int?` / `artifactMime String?`); Python 渲染成功末行 stdout `ARTIFACT_PATH=...` 由 Node parse 回写. Admin 6 个 API + 用户 3 个 API, 2 个页面 `/reports` 与 `/admin/reports`. 权限 `report:config` (admin-only 新增) + 复用既有 `report:export` (admin+researcher+viewer 持有).

**Tech Stack:**
- Next.js 15.5 + React 19 + antd 5 + @ant-design/icons (已有)
- Prisma 5 + MySQL 5.7 (已有)
- Python 3.x + reportlab + matplotlib + pandas + openpyxl + pyarrow + pymysql (新引入, 6 个包)
- cron-parser (npm, 已有)

## Global Constraints

1. **路径全部位于** `platform/src/app/**`、`platform/src/lib/**`、`platform/src/types/**`、`platform/prisma/**`、`scripts/**`. 不创建顶层目录.
2. **不加 npm 依赖**. 仅 Python 新增 6 个包: `reportlab>=4.0`, `matplotlib>=3.8`, `pandas>=2.0`, `openpyxl>=3.1`, `pyarrow>=14.0`, `pymysql>=1.0`. 用 `pip install -r scripts/requirements.txt` 安装.
3. **不复用权限码 `report:export` 之外另建新码**: 本阶段用既有 `report:export` (admin+researcher+viewer 持有) 守 `/reports` 与 `/api/reports/*`; 新增 `report:config` 仅 admin 持有, 守 `/admin/reports` 与 `/api/admin/reports/*`.
4. **错误模式与 Phase 10a 一致**: 业务保护错误结构化 `400 {error, field?}`; `requirePermission` 抛 → 500 (Phase 8 carryover, Phase 10c 修).
5. **status enum 实际值**: `"pending" | "running" | "done" | "failed"` (`job-manager.ts:12`), 不是 `"succeeded"`. ReportSummary / 文档 / UI 全部用 `done`.
6. **artifact 路径**: `data/reports/<YYYY-MM>/<jobId>.<ext>`, UTC 月份, `<ext>` 是 `pdf|csv|xlsx`.
7. **artifactMime 标准 MIME**: `application/pdf` / `text/csv; charset=utf-8` / `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
8. **下载响应**: `Content-Disposition: attachment; filename="<jobId>.<ext>"` (ASCII 文件名). 文件不存在 → 404 `{error: "artifact missing"}`.
9. **params 验证**: 集中函数 `validateReportParams(type, params): { ok: true } | { ok: false, field: string }`. 失败返回 `400 {error: "invalid params", field}`.
10. **type 白名单**: `"stock_research" | "screener_result" | "watchlist_snapshot" | "market_summary"`. 任何其他值 → 400.
11. **stock_research.codes**: 1–10 个, 每个 `/^[0-9]{6}$/`. 越界或格式不对 → 400 field=codes.
12. **screener_result.query**: 任意 object, 必须是 `JSON.parse` 不抛. 不深入校验字段 (Phase 5 screener 已在 run route 兜底).
13. **watchlist_snapshot.ownerUserId**: 留空或非空字符串. 非空时必须存在该 userId → 否则 400.
14. **market_summary.date**: 留空或 `YYYY-MM-DD`. 非空时必须 ≤ 今日 (Asia/Shanghai) → 否则 400. 找不到对应交易日 K 线 → 报告生成失败, error="no trading data on <date>".
15. **cron 验证**: 用 `cron-parser` 的 `CronExpressionParser.parse(cron).next()` 必须不抛; cron 字符串长度 ≤ 100.
16. **列表分页**: `/api/reports` 与 `/api/admin/reports` 默认 `limit=20`, 上限 `100`. 按 `createdAt DESC` 排序.
17. **CSV 编码**: 写文件时 UTF-8 with BOM (`﻿` 前缀), Excel 中文不乱码.
18. **PDF 字体**: reportlab 注册 `scripts/fonts/NotoSansSC-Regular.otf` (OpenType). 缺失字体 → Python exit 1 + stderr 写 CollectionJob.error.
19. **Python stdout 协议**: 渲染成功末行必须 `ARTIFACT_PATH=<absolute path>`. Node 端按正则末行解析. 渲染失败 → exit ≠ 0 + stderr 后 4KB 进 error.
20. **Python CLI**: `python scripts/generate_report.py --job-id <int> --params '<json>'`. jobId 用于路径.
21. **生成时长**: 复用现有 30 min stale-recovery; 单次 5 分钟内未结束视为可疑但 v1 不主动 timeout.
22. **永久保留**: admin 手动删除; 不实现 retention 任务.
23. **中文文案**: 与 Phase 10a 一致.
24. **tsc 严格**: `npx tsc --noEmit` exit 0.
25. **Git-Bash UTF-8 截断陷阱**: curl 含 CJK 用 `--data-binary @file` (项目 memory).
26. **PDF 中文标点**: NotoSansSC 已覆盖常用 CJK 标点; 测试时确认 PDF 不出 □□□.

---

## File Structure

| 文件                                                                                              | 类型     | 责任                                                              |
|---------------------------------------------------------------------------------------------------|----------|-------------------------------------------------------------------|
| `platform/prisma/schema.prisma`                                                                   | 修改     | CollectionJob 加 4 列                                              |
| `platform/prisma/migrations/<ts>_job_artifact_columns/migration.sql`                              | 新增     | DDL: 4 列 + 1 索引                                                 |
| `platform/prisma/seed.ts`                                                                         | 修改     | 改 `report:export.name` + 加 `report:config` + viewer 加 report:export |
| `platform/src/types/reports.ts`                                                                   | 新增     | ReportType / ReportStatus / ReportSummary 类型                     |
| `platform/src/lib/report-types.ts`                                                                | 新增     | ARTIFACT_MIMES + ARTIFACT_EXT 常量映射                              |
| `platform/src/lib/report-params.ts`                                                               | 新增     | validateReportParams(type, params) 集中校验                        |
| `platform/src/lib/job-manager.ts`                                                                 | 修改     | TaskName 加 "report"; buildCommand 加 ctx; ARTIFACT_PATH 解析       |
| `platform/src/app/api/admin/reports/route.ts`                                                     | 新增     | POST + GET                                                        |
| `platform/src/app/api/admin/reports/[id]/route.ts`                                                | 新增     | GET + PATCH + DELETE                                              |
| `platform/src/app/api/admin/reports/[id]/run/route.ts`                                           | 新增     | POST (立即触发)                                                    |
| `platform/src/app/api/reports/route.ts`                                                           | 新增     | GET (公开列表)                                                     |
| `platform/src/app/api/reports/[id]/route.ts`                                                      | 新增     | GET (详情)                                                         |
| `platform/src/app/api/reports/[id]/download/route.ts`                                             | 新增     | GET (下载)                                                         |
| `platform/src/app/(dashboard)/admin/reports/page.tsx`                                             | 新增     | server 包装                                                        |
| `platform/src/app/(dashboard)/admin/reports/SchedulesPage.tsx`                                    | 新增     | admin 列表 + 操作                                                  |
| `platform/src/app/(dashboard)/admin/reports/ScheduleFormModal.tsx`                                | 新增     | 创建/编辑表单                                                      |
| `platform/src/app/(dashboard)/reports/page.tsx`                                                   | 新增     | server 包装                                                        |
| `platform/src/app/(dashboard)/reports/ReportsBrowsePage.tsx`                                      | 新增     | 报告浏览 + 下载                                                    |
| `platform/src/app/(dashboard)/DashboardShell.tsx`                                                 | 修改     | 加 /admin/reports 菜单项 + ScheduleOutlined import                  |
| `scripts/requirements.txt`                                                                        | 新增     | Python 依赖                                                        |
| `scripts/fonts/NotoSansSC-Regular.otf`                                                            | 新增(二进制) | 中文字体 (OFL)                                                 |
| `scripts/generate_report.py`                                                                      | 新增     | CLI + 4 render_* 函数                                              |

每个 task 独立 commit, 独立 review.

---

### Task 1: Prisma Schema 迁移 + 权限 seed + 共享类型 + params 验证

**Files:**
- Modify: `platform/prisma/schema.prisma:80-100`
- Create: `platform/prisma/migrations/<timestamp>_job_artifact_columns/migration.sql`
- Modify: `platform/prisma/seed.ts:6-22`
- Create: `platform/src/types/reports.ts`
- Create: `platform/src/lib/report-types.ts`
- Create: `platform/src/lib/report-params.ts`

**Interfaces:**
- Consumes: 既有 `CollectionJob` Prisma 模型
- Produces:
  - `ReportType` union (`"stock_research" | "screener_result" | "watchlist_snapshot" | "market_summary"`)
  - `ReportStatus` union (`"pending" | "running" | "done" | "failed"`)
  - `ReportSummary` / `ReportSummaryWithParams` interfaces
  - `ARTIFACT_EXT_TO_MIME: Record<string, string>` mapping
  - `validateReportParams(type, params): { ok: true; value: ValidatedParams } | { ok: false; field: string }`

- [ ] **Step 1: 写 Prisma 迁移 SQL**

创建 `platform/prisma/migrations/20260812000000_job_artifact_columns/migration.sql`:

```sql
-- AlterTable
ALTER TABLE CollectionJob
  ADD COLUMN `params` JSON NULL,
  ADD COLUMN `artifactPath` VARCHAR(512) NULL,
  ADD COLUMN `artifactSize` INT NULL,
  ADD COLUMN `artifactMime` VARCHAR(128) NULL;

-- CreateIndex
CREATE INDEX `CollectionJob_taskName_status_createdAt_idx`
  ON `CollectionJob` (`taskName`, `status`, `createdAt` DESC);
```

- [ ] **Step 2: 改 `platform/prisma/schema.prisma`**

修改 `CollectionJob` 模型 (line 80-100), 加 4 列 + 索引:

```prisma
model CollectionJob {
  id          Int       @id @default(autoincrement())
  taskName    String
  status      String
  trigger     String
  cron        String?
  scheduledAt DateTime?
  startedAt   DateTime?
  finishedAt  DateTime?
  total       Int       @default(0)
  done        Int       @default(0)
  failed      Int       @default(0)
  error       String?
  logTail     String    @db.Text
  createdAt   DateTime  @default(now())

  // 新增 4 列:
  params       Json?
  artifactPath String?  @db.VarChar(512)
  artifactSize Int?
  artifactMime String?  @db.VarChar(128)

  logs CollectionLog[]

  @@index([status, scheduledAt])
  @@index([taskName, status])
  @@index([taskName, status, createdAt(sort: Desc)])
}
```

- [ ] **Step 3: 应用 migration + 生成 client**

Run:
```bash
cd platform && npx prisma migrate dev --name job_artifact_columns
```
Expected: `Migration successful`, Prisma Client regenerated.

- [ ] **Step 4: 验证 schema**

Run:
```bash
mysql -u root -pAdmin909217 -e "DESCRIBE CollectionJob" stock_platform
```
Expected: 看到 `params`, `artifactPath`, `artifactSize`, `artifactMime` 4 列.

- [ ] **Step 5: 改 `platform/prisma/seed.ts`**

修改 `PERMISSIONS` (line 6-16) 与 `ROLE_PERMS` (line 18-22):

```ts
const PERMISSIONS = [
  { code: "data:read", name: "查看数据" },
  { code: "screener:run", name: "运行选股" },
  { code: "backtest:run", name: "运行回测" },
  { code: "factor:run", name: "运行因子分析" },
  { code: "realtime:read", name: "查看实时行情" },
  { code: "report:export", name: "浏览与下载报告" },        // 改 name (语义从"导出报告"改为"浏览与下载报告")
  { code: "report:config", name: "配置报告调度" },          // 新增
  { code: "job:run", name: "触发采集任务" },
  { code: "admin:user", name: "管理用户" },
  { code: "admin:role", name: "管理角色" }
];

const ROLE_PERMS: Record<string, string[]> = {
  admin: PERMISSIONS.map(p => p.code),                       // admin 自动获得 report:config
  researcher: ["data:read", "screener:run", "backtest:run", "factor:run", "report:export"],
  viewer: ["data:read", "realtime:read", "report:export"]   // 加 report:export
};
```

- [ ] **Step 6: 应用 seed**

Run:
```bash
cd platform && npx prisma db seed
```
Expected: `seed done`. 自动重建 RolePermission.

- [ ] **Step 7: 验证权限**

Run:
```bash
mysql -u root -pAdmin909217 -e "SELECT p.code, GROUP_CONCAT(rp.roleId) FROM Permission p LEFT JOIN RolePermission rp ON p.id=rp.permissionId WHERE p.code LIKE 'report:%' GROUP BY p.code" stock_platform
```
Expected: 看到 `report:config` 仅 1 行关联 (admin), `report:export` 3 行关联 (admin+researcher+viewer).

- [ ] **Step 8: 创建 `platform/src/types/reports.ts`**

```ts
export type ReportType =
  | "stock_research"
  | "screener_result"
  | "watchlist_snapshot"
  | "market_summary";

export type ReportStatus = "pending" | "running" | "done" | "failed";

export interface ReportSummary {
  id: number;
  type: ReportType;
  status: ReportStatus;
  scheduledCron: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  createdBy: { id: number; username: string } | null;
}

export interface ReportSummaryWithParams extends ReportSummary {
  params: unknown;
}
```

- [ ] **Step 9: 创建 `platform/src/lib/report-types.ts`**

```ts
export const REPORT_TYPES = [
  "stock_research",
  "screener_result",
  "watchlist_snapshot",
  "market_summary",
] as const;

export const REPORT_TYPE_LABEL: Record<string, string> = {
  stock_research: "个股研究",
  screener_result: "选股结果",
  watchlist_snapshot: "自选股快照",
  market_summary: "市场摘要",
};

export const REPORT_TYPE_EXT: Record<string, string> = {
  stock_research: "pdf",
  screener_result: "csv",
  watchlist_snapshot: "csv",
  market_summary: "pdf",
};

export const REPORT_TYPE_MIME: Record<string, string> = {
  pdf: "application/pdf",
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
```

- [ ] **Step 10: 创建 `platform/src/lib/report-params.ts`**

```ts
import type { ReportType } from "@/types/reports";

export interface StockResearchParams { type: "stock_research"; codes: string[] }
export interface ScreenerResultParams { type: "screener_result"; query: Record<string, unknown> }
export interface WatchlistSnapshotParams { type: "watchlist_snapshot"; ownerUserId?: string }
export interface MarketSummaryParams { type: "market_summary"; date?: string }

export type ValidatedReportParams =
  | StockResearchParams
  | ScreenerResultParams
  | WatchlistSnapshotParams
  | MarketSummaryParams;

const CODE_RE = /^[0-9]{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateReportParams(
  type: ReportType,
  raw: unknown,
): { ok: true; value: ValidatedReportParams } | { ok: false; field: string } {
  if (!raw || typeof raw !== "object") return { ok: false, field: "params" };
  const obj = raw as Record<string, unknown>;

  if (type === "stock_research") {
    const codes = obj.codes;
    if (!Array.isArray(codes) || codes.length === 0 || codes.length > 10) {
      return { ok: false, field: "codes" };
    }
    if (!codes.every(c => typeof c === "string" && CODE_RE.test(c))) {
      return { ok: false, field: "codes" };
    }
    return { ok: true, value: { type, codes } };
  }

  if (type === "screener_result") {
    const query = obj.query;
    if (!query || typeof query !== "object" || Array.isArray(query)) {
      return { ok: false, field: "query" };
    }
    return { ok: true, value: { type, query: query as Record<string, unknown> } };
  }

  if (type === "watchlist_snapshot") {
    const ownerUserId = obj.ownerUserId;
    if (ownerUserId !== undefined && typeof ownerUserId !== "string") {
      return { ok: false, field: "ownerUserId" };
    }
    return { ok: true, value: { type, ownerUserId: ownerUserId as string | undefined } };
  }

  if (type === "market_summary") {
    const date = obj.date;
    if (date !== undefined && (typeof date !== "string" || !DATE_RE.test(date))) {
      return { ok: false, field: "date" };
    }
    return { ok: true, value: { type, date: date as string | undefined } };
  }

  return { ok: false, field: "type" };
}
```

- [ ] **Step 11: 验证 tsc**

Run: `cd platform && npx tsc --noEmit`
Expected: `exit 0`.

- [ ] **Step 12: Commit**

```bash
cd platform
git add prisma/schema.prisma prisma/migrations/20260812000000_job_artifact_columns/migration.sql prisma/seed.ts src/types/reports.ts src/lib/report-types.ts src/lib/report-params.ts
git commit -m "feat(reports): schema columns + report types + params validation (T1)"
```

---

### Task 2: Python 报告渲染脚本 + 中文字体 + 依赖

**Files:**
- Create: `scripts/requirements.txt`
- Create: `scripts/fonts/NotoSansSC-Regular.otf` (二进制, 手工放置)
- Create: `scripts/generate_report.py`

**Interfaces:**
- Consumes: T1 schema columns; `REPO_ROOT/data/{daily,stock_list,adjust_factors}/*.parquet`; MySQL `User` / `UserWatchlist` 表
- Produces: stdout `ARTIFACT_PATH=<absolute path>` 末行; 文件 `data/reports/<YYYY-MM>/<jobId>.<ext>`

- [ ] **Step 1: 创建 `scripts/requirements.txt`**

```
reportlab>=4.0
matplotlib>=3.8
pandas>=2.0
openpyxl>=3.1
pyarrow>=14.0
pymysql>=1.0
```

- [ ] **Step 2: 安装 Python 依赖**

Run: `cd /e/ToolDevelop/Stock && python -m pip install -r scripts/requirements.txt`
Expected: 全部安装成功. 若失败回退到 venv:

```bash
cd /e/ToolDevelop/Stock
python -m venv .venv
source .venv/Scripts/activate   # Git-Bash
pip install -r scripts/requirements.txt
```

- [ ] **Step 3: 放置中文字体**

下载 `NotoSansSC-Regular.otf` (或 `.ttf`) from Google Fonts (OFL 协议). 放到 `scripts/fonts/NotoSansSC-Regular.otf`.

若离线: 用浏览器下载 https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF/SimplifiedChinese/NotoSansCJKsc-Regular.otf → 重命名为 `NotoSansSC-Regular.otf`.

Verify: `ls -la scripts/fonts/NotoSansSC-Regular.otf` 文件存在, 大小约 10MB.

- [ ] **Step 4: 创建 `scripts/generate_report.py` (骨架)**

创建 `scripts/generate_report.py`:

```python
#!/usr/bin/env python
"""Report renderer for Phase 10b. Invoked by Node JobManager via child_process.spawn.

CLI:
    python scripts/generate_report.py --job-id <int> --params '<json>'

Output protocol:
    - Progress: prints to stdout (Node collects to logTail)
    - Success: LAST line of stdout must be exactly 'ARTIFACT_PATH=<absolute path>'
    - Failure: exit code != 0; Node captures stderr tail into CollectionJob.error
"""
from __future__ import annotations

import argparse
import json
import sys
import traceback
from datetime import datetime, timedelta, timezone
from pathlib import Path

# REPO_ROOT is two parents up from this script (scripts/ -> REPO_ROOT)
REPO_ROOT = Path(__file__).resolve().parent.parent
FONT_PATH = REPO_ROOT / "scripts" / "fonts" / "NotoSansSC-Regular.otf"

# 报告目录 (按月分目录)
def reports_dir() -> Path:
    month = datetime.now(timezone.utc).strftime("%Y-%m")
    d = REPO_ROOT / "data" / "reports" / month
    d.mkdir(parents=True, exist_ok=True)
    return d


def emit_artifact_path(path: Path) -> None:
    """末行打印 ARTIFACT_PATH=... 供 Node 解析."""
    print(f"ARTIFACT_PATH={path.resolve()}", flush=True)


def fail(message: str) -> None:
    """打印错误到 stderr, exit 1."""
    print(message, file=sys.stderr, flush=True)
    sys.exit(1)


def parse_args() -> tuple[int, dict]:
    p = argparse.ArgumentParser()
    p.add_argument("--job-id", type=int, required=True)
    p.add_argument("--params", type=str, required=True)
    args = p.parse_args()
    try:
        params = json.loads(args.params)
    except json.JSONDecodeError as e:
        fail(f"invalid params JSON: {e}")
    return args.job_id, params


def main() -> None:
    job_id, params = parse_args()
    report_type = params.get("type")
    print(f"start type={report_type} job_id={job_id}", flush=True)

    try:
        if report_type == "stock_research":
            render_stock_research(job_id, params)
        elif report_type == "screener_result":
            render_screener_result(job_id, params)
        elif report_type == "watchlist_snapshot":
            render_watchlist_snapshot(job_id, params)
        elif report_type == "market_summary":
            render_market_summary(job_id, params)
        else:
            fail(f"unknown report type: {report_type}")
    except Exception as e:
        traceback.print_exc(file=sys.stderr)
        fail(f"render failed: {e}")


# === 占位: 4 个 render_* 函数在 Step 5-8 实现 ===
def render_stock_research(job_id: int, params: dict) -> None:
    raise NotImplementedError
def render_screener_result(job_id: int, params: dict) -> None:
    raise NotImplementedError
def render_watchlist_snapshot(job_id: int, params: dict) -> None:
    raise NotImplementedError
def render_market_summary(job_id: int, params: dict) -> None:
    raise NotImplementedError


if __name__ == "__main__":
    main()
```

- [ ] **Step 5: 实现 `render_stock_research`**

替换上面的占位:

```python
def render_stock_research(job_id: int, params: dict) -> None:
    """单 PDF, 每只股票一个 section: 标题 + K 线图 + 关键指标 + 调整后价格图."""
    import pandas as pd
    import pyarrow.parquet as pq
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import cm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas

    codes = params.get("codes", [])
    if not (1 <= len(codes) <= 10):
        fail(f"codes must be 1-10, got {len(codes)}")
    if not all(isinstance(c, str) and len(c) == 6 and c.isdigit() for c in codes):
        fail(f"all codes must be 6 digits, got {codes}")

    pdfmetrics.registerFont(TTFont("NotoSansSC", str(FONT_PATH)))
    output = reports_dir() / f"{job_id}.pdf"
    c = canvas.Canvas(str(output), pagesize=A4)

    # 读取 stock_list
    try:
        stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    except Exception as e:
        fail(f"failed to read stock_list.parquet: {e}")
    stock_by_code = {str(row["code"]).zfill(6): row for _, row in stock_list.iterrows()}

    for idx, code in enumerate(codes):
        print(f"[{idx + 1}/{len(codes)}] rendering {code}", flush=True)
        stock = stock_by_code.get(code)
        if stock is None:
            print(f"  warn: {code} not in stock_list, skip", flush=True)
            continue

        # 读 daily parquet
        try:
            daily = pq.read_table(REPO_ROOT / "data" / "daily" / f"{code}.parquet").to_pandas()
        except Exception:
            print(f"  warn: no daily data for {code}, skip", flush=True)
            continue

        # 读 adjust_factors (optional)
        adjust = None
        adj_path = REPO_ROOT / "data" / "adjust_factors" / f"{code}.parquet"
        if adj_path.exists():
            try:
                adjust = pq.read_table(adj_path).to_pandas()
            except Exception:
                adjust = None

        _draw_stock_page(c, code, stock, daily, adjust)

    c.save()
    emit_artifact_path(output)


def _draw_stock_page(c, code, stock, daily, adjust) -> None:
    """单只股票一页 PDF."""
    import io
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from reportlab.lib.units import cm
    from reportlab.pdfgen import canvas

    width, height = c._pagesize

    # 标题
    name = stock.get("displayName") or stock.get("name") or ""
    industry = stock.get("industry") or "—"
    market = stock.get("market") or "—"
    list_date = stock.get("listDate") or stock.get("list_date") or "—"

    c.setFont("NotoSansSC", 16)
    c.drawString(2 * cm, height - 2 * cm, f"{code} {name}")
    c.setFont("NotoSansSC", 10)
    c.drawString(2 * cm, height - 2.7 * cm, f"行业: {industry}    市场: {market}    上市: {list_date}")

    # K 线图 (近 250 日)
    recent = daily.tail(250).copy()
    if recent.empty:
        c.showPage()
        return

    # 计算 MA
    for n in [5, 10, 20]:
        recent[f"MA{n}"] = recent["close"].rolling(n).mean()

    fig, ax = plt.subplots(figsize=(8, 4))
    ax.plot(recent.index, recent["close"], label="Close", color="black", linewidth=1)
    for n, color in [(5, "red"), (10, "orange"), (20, "blue")]:
        ax.plot(recent.index, recent[f"MA{n}"], label=f"MA{n}", color=color, linewidth=0.8)
    ax.set_title(f"{code} 日线 (近 250 日)")
    ax.legend(loc="best", fontsize=8)
    ax.grid(True, alpha=0.3)

    buf = io.BytesIO()
    fig.tight_layout()
    fig.savefig(buf, format="png", dpi=100)
    plt.close(fig)
    buf.seek(0)
    from reportlab.lib.utils import ImageReader
    img = ImageReader(buf)
    c.drawImage(img, 2 * cm, height - 13 * cm, width=16 * cm, height=8 * cm, preserveAspectRatio=True)

    # 关键指标表
    latest = recent.iloc[-1]
    high_52w = recent["high"].max()
    low_52w = recent["low"].min()
    c.setFont("NotoSansSC", 10)
    y = height - 15 * cm
    rows = [
        ("最新价", f"{latest['close']:.2f}"),
        ("当日成交额", f"{latest.get('amount', 0):,.0f}" if 'amount' in latest.index else "—"),
        ("当日涨跌幅", f"{(latest['close'] / recent.iloc[-2]['close'] - 1) * 100:.2f}%" if len(recent) >= 2 else "—"),
        ("52 周高", f"{high_52w:.2f}"),
        ("52 周低", f"{low_52w:.2f}"),
    ]
    for label, val in rows:
        c.drawString(2 * cm, y, f"{label}: {val}")
        y -= 0.6 * cm

    # 调整后价格对比 (近 30 日, 若 adjust 存在)
    if adjust is not None and not adjust.empty:
        last30 = recent.tail(30).copy()
        last30_reset = last30.reset_index()
        fig2, ax2 = plt.subplots(figsize=(8, 3))
        ax2.plot(range(len(last30_reset)), last30_reset["close"], label="不复权", color="gray")
        # 应用 adjust 因子 (前复权 close = close * adj_factor / 最新 adj_factor)
        if "adjFactor" in adjust.columns:
            last30_reset["date"] = pd.to_datetime(last30_reset["index"]).dt.strftime("%Y%m%d")
            adj_map = dict(zip(adjust["date"].astype(str), adjust["adjFactor"]))
            latest_adj = adjust["adjFactor"].iloc[-1]
            last30_reset["adjClose"] = last30_reset.apply(
                lambda r: r["close"] * adj_map.get(str(r["date"]), latest_adj) / latest_adj,
                axis=1,
            )
            ax2.plot(range(len(last30_reset)), last30_reset["adjClose"], label="前复权", color="red")
        ax2.set_title(f"{code} 前复权 vs 不复权 (近 30 日)")
        ax2.legend(loc="best", fontsize=8)
        ax2.grid(True, alpha=0.3)
        buf2 = io.BytesIO()
        fig2.tight_layout()
        fig2.savefig(buf2, format="png", dpi=100)
        plt.close(fig2)
        buf2.seek(0)
        img2 = ImageReader(buf2)
        c.drawImage(img2, 2 * cm, 2 * cm, width=16 * cm, height=5 * cm, preserveAspectRatio=True)

    c.showPage()
```

- [ ] **Step 6: 实现 `render_screener_result`**

```python
def render_screener_result(job_id: int, params: dict) -> None:
    """调用 /api/screener/run 同款算法, 输出 csv + xlsx 到 data/reports/<YYYY-MM>/<jobId>.{csv,xlsx}.

    v1 简化: 在 Python 端 inline 实现基础筛选 (PE / PB / 总市值), 不调用 Node 端.
    更复杂筛选规则后续接入.
    """
    import io
    import pandas as pd
    import pyarrow.parquet as pq
    from openpyxl import Workbook
    from openpyxl.styles import Font

    query = params.get("query", {})
    print(f"screener query: {json.dumps(query, ensure_ascii=False)}", flush=True)

    # 简化: 仅支持 industry / code 前缀过滤 + 输出全量 daily 数据
    # 更复杂筛选规则后续扩展
    daily_dir = REPO_ROOT / "data" / "daily"
    stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()

    # 应用 industry 过滤
    if "industry" in query and query["industry"]:
        industry = query["industry"]
        codes = set(stock_list[stock_list["industry"] == industry]["code"].astype(str).str.zfill(6))
    else:
        codes = set(stock_list["code"].astype(str).str.zfill(6))

    print(f"filtered to {len(codes)} stocks", flush=True)

    rows = []
    for code in sorted(codes):
        path = daily_dir / f"{code}.parquet"
        if not path.exists():
            continue
        try:
            df = pq.read_table(path).to_pandas()
        except Exception:
            continue
        if df.empty:
            continue
        latest = df.iloc[-1]
        meta = stock_list[stock_list["code"].astype(str).str.zfill(6) == code]
        name = meta["displayName"].iloc[0] if not meta.empty else ""
        industry = meta["industry"].iloc[0] if not meta.empty else ""
        rows.append({
            "code": code,
            "name": name,
            "industry": industry,
            "date": str(latest.get("date", "")),
            "close": float(latest["close"]),
            "open": float(latest["open"]),
            "high": float(latest["high"]),
            "low": float(latest["low"]),
            "volume": float(latest.get("volume", 0)),
            "amount": float(latest.get("amount", 0)),
        })

    df_out = pd.DataFrame(rows)

    # CSV (UTF-8 BOM)
    csv_path = reports_dir() / f"{job_id}.csv"
    df_out.to_csv(csv_path, index=False, encoding="utf-8-sig")

    # XLSX
    xlsx_path = reports_dir() / f"{job_id}.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "screener"
    if not df_out.empty:
        ws.append(list(df_out.columns))
        for cell in ws[1]:
            cell.font = Font(bold=True)
        for _, r in df_out.iterrows():
            ws.append([r[c] for c in df_out.columns])
        # 列宽自适应
        for col_idx, col_name in enumerate(df_out.columns, 1):
            max_len = max(
                [len(str(col_name))] + [len(str(v)) for v in df_out[col_name].head(100)]
            )
            ws.column_dimensions[ws.cell(row=1, column=col_idx).column_letter].width = min(max_len + 2, 30)
    wb.save(xlsx_path)

    emit_artifact_path(csv_path)
    print(f"ARTIFACT_XLSX_PATH={xlsx_path.resolve()}", flush=True)
```

- [ ] **Step 7: 实现 `render_watchlist_snapshot`**

```python
def render_watchlist_snapshot(job_id: int, params: dict) -> None:
    """CSV: UserWatchlist join User + stock_list."""
    import pandas as pd
    import pymysql
    import pyarrow.parquet as pq

    owner = params.get("ownerUserId")
    print(f"watchlist_snapshot owner={owner or '<all>'}", flush=True)

    # 从 .env 或环境变量读 DB 配置
    import os
    db_cfg = {
        "host": os.environ.get("DB_HOST", "127.0.0.1"),
        "port": int(os.environ.get("DB_PORT", "3306")),
        "user": os.environ.get("DB_USER", "root"),
        "password": os.environ.get("DB_PASSWORD", "Admin909217"),
        "database": os.environ.get("DB_NAME", "stock_platform"),
        "charset": "utf8mb4",
    }
    conn = pymysql.connect(**db_cfg)
    try:
        sql = """
            SELECT uw.userId, u.username, uw.code, uw.createdAt
            FROM UserWatchlist uw
            JOIN User u ON u.id = uw.userId
            {where}
            ORDER BY uw.userId ASC, uw.code ASC
        """.format(where=("WHERE uw.userId = %s" if owner else ""))
        with conn.cursor() as cur:
            if owner:
                cur.execute(sql, (int(owner),))
            else:
                cur.execute(sql)
            rows = cur.fetchall()
    finally:
        conn.close()

    stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    name_by_code = {
        str(r["code"]).zfill(6): r.get("displayName", "")
        for _, r in stock_list.iterrows()
    }

    out_path = reports_dir() / f"{job_id}.csv"
    with open(out_path, "w", encoding="utf-8-sig", newline="") as f:
        import csv
        w = csv.writer(f)
        w.writerow(["userId", "username", "stockCode", "stockName", "addedAt"])
        for user_id, username, code, created_at in rows:
            code_z = str(code).zfill(6)
            w.writerow([user_id, username, code_z, name_by_code.get(code_z, ""), str(created_at)])

    emit_artifact_path(out_path)
```

- [ ] **Step 8: 实现 `render_market_summary`**

```python
def render_market_summary(job_id: int, params: dict) -> None:
    """单 PDF: 全市场 daily 聚合, 涨跌幅 / 成交额榜 + 行业聚合."""
    import io
    from datetime import datetime, timedelta, timezone

    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import pandas as pd
    import pyarrow.parquet as pq
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import cm
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    from reportlab.pdfgen import canvas
    from reportlab.lib.utils import ImageReader

    # 决定日期
    shanghai = timezone(timedelta(hours=8))
    today_sh = datetime.now(shanghai).date()
    yesterday = today_sh - timedelta(days=1)
    while yesterday.weekday() >= 5:  # 周六(5)/周日(6) → 向前
        yesterday -= timedelta(days=1)
    target_date = params.get("date") or yesterday.strftime("%Y-%m-%d")
    print(f"market_summary target_date={target_date}", flush=True)

    pdfmetrics.registerFont(TTFont("NotoSansSC", str(FONT_PATH)))
    output = reports_dir() / f"{job_id}.pdf"

    # 聚合全市场
    daily_dir = REPO_ROOT / "data" / "daily"
    stock_list = pq.read_table(REPO_ROOT / "data" / "stock_list.parquet").to_pandas()
    name_by_code = {
        str(r["code"]).zfill(6): r.get("displayName", "")
        for _, r in stock_list.iterrows()
    }
    industry_by_code = {
        str(r["code"]).zfill(6): r.get("industry", "")
        for _, r in stock_list.iterrows()
    }

    found = 0
    rows = []
    for code in name_by_code:
        path = daily_dir / f"{code}.parquet"
        if not path.exists():
            continue
        try:
            df = pq.read_table(path).to_pandas()
        except Exception:
            continue
        if df.empty:
            continue
        # 找到 target_date 行
        df["date_str"] = df["date"].astype(str)
        target = df[df["date_str"] == target_date.replace("-", "")]
        if target.empty:
            target = df[df["date_str"] == target_date]
        if target.empty:
            continue
        row = target.iloc[-1]
        prev_close = None
        prev_idx = df.index.get_loc(target.index[-1])
        if prev_idx > 0:
            prev_close = float(df.iloc[prev_idx - 1]["close"])
        pct = ((float(row["close"]) / prev_close) - 1) * 100 if prev_close else 0.0
        rows.append({
            "code": code,
            "name": name_by_code.get(code, ""),
            "industry": industry_by_code.get(code, ""),
            "close": float(row["close"]),
            "pctChange": pct,
            "amount": float(row.get("amount", 0)),
            "volume": float(row.get("volume", 0)),
        })
        found += 1

    if found == 0:
        fail(f"no trading data on {target_date}")

    df = pd.DataFrame(rows)
    print(f"aggregated {len(df)} stocks for {target_date}", flush=True)

    # 总成交额 (亿元)
    total_amount_yi = df["amount"].sum() / 1e8
    up = (df["pctChange"] > 0).sum()
    down = (df["pctChange"] < 0).sum()
    flat = (df["pctChange"] == 0).sum()

    gainers = df.nlargest(10, "pctChange")
    losers = df.nsmallest(10, "pctChange")
    top_amount = df.nlargest(10, "amount")
    industry_pct = df.groupby("industry")["pctChange"].mean().sort_values()
    industry_top = industry_pct.nlargest(5)
    industry_bot = industry_pct.nsmallest(5)

    # PDF
    c = canvas.Canvas(str(output), pagesize=A4)
    width, height = c._pagesize

    c.setFont("NotoSansSC", 18)
    c.drawString(2 * cm, height - 2 * cm, f"A 股市场摘要 · {target_date}")
    c.setFont("NotoSansSC", 12)
    c.drawString(2 * cm, height - 3 * cm, f"覆盖 {len(df)} 只股票, 总成交额 {total_amount_yi:.2f} 亿元")
    c.drawString(2 * cm, height - 3.7 * cm, f"上涨 {up} / 下跌 {down} / 平盘 {flat}")

    # 涨幅榜
    y = height - 5 * cm
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, y, "涨幅榜 Top 10")
    y -= 0.7 * cm
    c.setFont("NotoSansSC", 10)
    for _, r in gainers.iterrows():
        c.drawString(2 * cm, y, f"{r['code']} {r['name'][:8]:<10} {r['pctChange']:+.2f}%")
        y -= 0.5 * cm
        if y < 5 * cm:
            break

    # 跌幅榜 (新页)
    c.showPage()
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, height - 2 * cm, "跌幅榜 Top 10")
    y = height - 3 * cm
    c.setFont("NotoSansSC", 10)
    for _, r in losers.iterrows():
        c.drawString(2 * cm, y, f"{r['code']} {r['name'][:8]:<10} {r['pctChange']:+.2f}%")
        y -= 0.5 * cm

    # 成交额 Top 10
    y -= 1 * cm
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, y, "成交额 Top 10 (亿元)")
    y -= 0.7 * cm
    c.setFont("NotoSansSC", 10)
    for _, r in top_amount.iterrows():
        c.drawString(2 * cm, y, f"{r['code']} {r['name'][:8]:<10} {r['amount']/1e8:.2f}")
        y -= 0.5 * cm

    # 行业聚合 (新页)
    c.showPage()
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, height - 2 * cm, "行业涨跌幅均值 Top 5")
    y = height - 3 * cm
    c.setFont("NotoSansSC", 10)
    for ind, pct in industry_top.items():
        c.drawString(2 * cm, y, f"{ind[:20]:<22} {pct:+.2f}%")
        y -= 0.5 * cm

    y -= 1 * cm
    c.setFont("NotoSansSC", 14)
    c.drawString(2 * cm, y, "行业涨跌幅均值 Bottom 5")
    y -= 0.7 * cm
    c.setFont("NotoSansSC", 10)
    for ind, pct in industry_bot.items():
        c.drawString(2 * cm, y, f"{ind[:20]:<22} {pct:+.2f}%")
        y -= 0.5 * cm

    c.save()
    emit_artifact_path(output)
```

- [ ] **Step 9: Standalone 验证 4 种 type**

Run:
```bash
cd /e/ToolDevelop/Stock
python scripts/generate_report.py --job-id 99991 --params '{"type":"stock_research","codes":["000001"]}'
ls -la data/reports/2026-08/99991.pdf   # 期望存在
file data/reports/2026-08/99991.pdf     # 期望 "PDF document"

python scripts/generate_report.py --job-id 99992 --params '{"type":"screener_result","query":{"industry":"银行"}}'
ls -la data/reports/2026-08/99992.csv   # 期望存在
head -2 data/reports/2026-08/99992.csv   # 期望看到表头 + 数据行

python scripts/generate_report.py --job-id 99993 --params '{"type":"watchlist_snapshot"}'
ls -la data/reports/2026-08/99993.csv   # 期望存在

python scripts/generate_report.py --job-id 99994 --params '{"type":"market_summary"}'
ls -la data/reports/2026-08/99994.pdf   # 期望存在
```

Expected: 4 个文件全部产出, stdout 末行各自 `ARTIFACT_PATH=...`.

- [ ] **Step 10: Commit (跳过 binary font, 见 commit 注释)**

```bash
cd /e/ToolDevelop/Stock
git add scripts/requirements.txt scripts/generate_report.py
git commit -m "feat(reports): Python renderer with 4 report types + CLI protocol (T2)

Note: scripts/fonts/NotoSansSC-Regular.otf is git-ignored (10MB binary);
run scripts/download_font.sh (out of scope here) or place manually."
```

注: 字体文件 10MB+ 二进制建议 git-ignore, 加 README 或下载脚本. v1 实施时手工放置, 不入库.

---

### Task 3: 扩展 JobManager 注册 "report" taskName + ARTIFACT_PATH 解析

**Files:**
- Modify: `platform/src/lib/job-manager.ts`

**Interfaces:**
- Consumes: T1 schema columns + 类型 (`ReportType` etc.)
- Produces:
  - `triggerManual(taskName, params?)` 新签名 (扩展可选 params)
  - `scheduleCron(taskName, cron, params?)` 新签名
  - `buildCommand(taskName, ctx)` 内部分支解析 "report" → `python scripts/generate_report.py --job-id ... --params ...`
  - `runOne` 末尾解析 stdout 末行 `ARTIFACT_PATH=...` → update CollectionJob (artifactPath / artifactSize / artifactMime)
  - 既有 4 个 taskName 行为不变 (buildCommand 既有分支透传 ctx 但忽略其字段)

- [ ] **Step 1: 改 TaskName union + 新增 Report job helper**

`platform/src/lib/job-manager.ts` line 11:

```ts
export type TaskName = "stock_list" | "daily" | "minute" | "adjust_factors" | "report";
```

- [ ] **Step 2: 扩 `triggerManual` 与 `scheduleCron` 签名**

修改 line 95-109 (`triggerManual`) 与 line 145-158 (`scheduleCron`), 加可选 `params`:

```ts
async triggerManual(taskName: TaskName, params?: unknown): Promise<JobRecord> {
  const job = await prisma.collectionJob.create({
    data: {
      taskName,
      status: "pending",
      trigger: "manual",
      scheduledAt: new Date(),
      logTail: "",
      params: params === undefined ? null : (params as any),
    },
  });
  const rec = toRecord(job);
  this.enqueue(rec.id);
  await this.runNext();
  return rec;
}
```

```ts
async scheduleCron(taskName: TaskName, cron: CronExpression, params?: unknown): Promise<JobRecord> {
  const next = CronExpressionParser.parse(cron).next().toDate();
  const job = await prisma.collectionJob.create({
    data: {
      taskName,
      status: "pending",
      trigger: "scheduled",
      cron,
      scheduledAt: next,
      logTail: "",
      params: params === undefined ? null : (params as any),
    },
  });
  return toRecord(job);
}
```

- [ ] **Step 3: 改 `runOne` 签名 + ARTIFACT_PATH 解析**

修改 line 228-299, 把 `runOne` 签名扩 `originalParams` 与 `taskName === "report"` 分支:

```ts
private async runOne(
  jobId: number,
  taskName: TaskName,
  originalTrigger?: TriggerKind,
  originalCron?: string | null,
  originalParams?: unknown,
): Promise<void> {
  // ... 既有逻辑 (startedAt, buildCommand, spawn) ...

  // 修改 buildCommand 调用:
  const { cmd, args } = buildCommand(taskName, { jobId, params: originalParams });
  const proc = spawn(cmd, args, { cwd: REPO_ROOT, env: process.env });

  // ... 既有 stdout/stderr 监听 ...

  proc.on("exit", async (code) => {
    this.state.currentProc = null;
    this.state.currentJobId = null;
    const finishedAt = new Date();

    // ARTIFACT_PATH 解析 (仅 taskName=report 关心)
    let artifactPath: string | null = null;
    let artifactSize: number | null = null;
    let artifactMime: string | null = null;
    const allLog = buf.join("\n");
    if (taskName === "report") {
      const m = allLog.match(/ARTIFACT_PATH=([^\s]+)/m);
      if (m) {
        artifactPath = m[1];
        try {
          const stat = await fs.stat(artifactPath);
          artifactSize = stat.size;
          const ext = path.extname(artifactPath).slice(1).toLowerCase();
          artifactMime = ext === "pdf" ? "application/pdf"
                       : ext === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                       : "text/csv; charset=utf-8";
        } catch {
          // artifactPath 文件不存在 → 视为部分失败
        }
      }
    }

    const ok = code === 0 && (taskName !== "report" || artifactPath !== null);
    await prisma.collectionJob.update({
      where: { id: jobId },
      data: {
        status: ok ? "done" : "failed",
        finishedAt,
        logTail: allLog.slice(-8000),
        error: ok ? null : (artifactPath === null && taskName === "report" ? "ARTIFACT_PATH not emitted" : `exit ${code}`),
        artifactPath,
        artifactSize,
        artifactMime,
      },
    });

    await this.rescheduleIfCron(taskName, originalTrigger, originalCron);
    await this.runNext();
  });

  // ... 既有 error handler 不变 ...
}
```

- [ ] **Step 4: 改 `buildCommand` 签名 + 加 "report" 分支**

修改 line 329-342:

```ts
function buildCommand(
  taskName: TaskName,
  ctx?: { jobId?: number; params?: unknown },
): { cmd: string; args: string[] } {
  if (taskName === "report") {
    if (ctx?.jobId === undefined) {
      throw new Error("buildCommand('report') requires ctx.jobId");
    }
    const json = JSON.stringify(ctx.params ?? {});
    return {
      cmd: PYTHON_CMD,
      args: [
        path.join(REPO_ROOT, "scripts", "generate_report.py"),
        "--job-id", String(ctx.jobId),
        "--params", json,
      ],
    };
  }
  if (taskName === "adjust_factors") {
    return { cmd: PYTHON_CMD, args: ["scripts/batch_fetch_adjust_factors.py"] };
  }
  const scriptMap: Record<Exclude<TaskName, "adjust_factors" | "report">, string> = {
    stock_list: "download_stock_list.py",
    daily: "download_daily.py",
    minute: "download_minute.py",
  };
  return { cmd: PYTHON_CMD, args: [scriptMap[taskName]] };
}
```

- [ ] **Step 5: 改 `logDirFor` (新增 report 分支)**

修改 line 321-327:

```ts
function logDirFor(taskName: TaskName): string {
  if (taskName === "stock_list") return "";
  if (taskName === "daily") return "daily";
  if (taskName === "minute") return "minute_5m";
  if (taskName === "adjust_factors") return "adjust_factors";
  if (taskName === "report") return "reports";
  return "daily";
}
```

- [ ] **Step 6: 改 `runNext` 把 params 传给 runOne**

修改 line 217-226:

```ts
const job = await prisma.collectionJob.findUnique({ where: { id: nextId } });
if (!job || job.status !== "pending") {
  await this.runNext();
  return;
}

this.state.currentJobId = nextId;
this.state.logBuffers.set(nextId, []);
await this.runOne(
  nextId,
  job.taskName as TaskName,
  job.trigger as TriggerKind,
  job.cron,
  job.params,    // 新增第 5 参数
);
```

- [ ] **Step 7: 改 `toRecord` 暴露新字段**

修改 line 302-319:

```ts
function toRecord(row: any): JobRecord {
  return {
    id: row.id,
    taskName: row.taskName,
    status: row.status,
    trigger: row.trigger,
    cron: row.cron,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    total: row.total,
    done: row.done,
    failed: row.failed,
    error: row.error,
    logTail: row.logTail ?? "",
    createdAt: row.createdAt,
    params: row.params,
    artifactPath: row.artifactPath,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
  };
}
```

并在 line 16-31 `JobRecord` interface 加新字段:

```ts
export interface JobRecord {
  // ... 既有字段 ...
  params: unknown | null;
  artifactPath: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
}
```

- [ ] **Step 8: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 9: 启动 dev + 跑一个 report job 端到端**

Run:
```bash
cd platform && npm run dev > /tmp/dev.log 2>&1 &
# 等 10s

# 登录 admin 拿 cookie
curl -s -c /tmp/c-admin.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"admin","password":"admin"}'

# 直接通过 prisma studio 或 mysql 插入一个 pending report job (绕过 admin API, 简化测试)
mysql -u root -pAdmin909217 stock_platform -e \
  "INSERT INTO CollectionJob (taskName, status, trigger, cron, scheduledAt, logTail, params) VALUES ('report', 'pending', 'manual', NULL, NOW(), '', JSON_OBJECT('type','stock_research','codes',JSON_ARRAY('000001')))"

# 等 30s, 看 job 状态
mysql -u root -pAdmin909217 stock_platform -e \
  "SELECT id, status, artifactPath, artifactSize, artifactMime FROM CollectionJob WHERE taskName='report' ORDER BY id DESC LIMIT 1"
```

Expected: status=done, artifactPath 指向 `data/reports/<YYYY-MM>/<id>.pdf`.

- [ ] **Step 10: Commit**

```bash
cd platform
git add src/lib/job-manager.ts
git commit -m "feat(reports): JobManager 'report' taskName + ARTIFACT_PATH parsing (T3)"
```

---

### Task 4: Admin API 路由 (6 个)

**Files:**
- Create: `platform/src/app/api/admin/reports/route.ts`
- Create: `platform/src/app/api/admin/reports/[id]/route.ts`
- Create: `platform/src/app/api/admin/reports/[id]/run/route.ts`

**Interfaces:**
- Consumes: T1 `validateReportParams`, T3 `triggerManual(jobId, params?)` 与 `scheduleCron`
- Produces:
  - `POST /api/admin/reports` (201/400)
  - `GET /api/admin/reports?type=&page=&limit=` (200 + ReportSummaryWithParams[])
  - `GET /api/admin/reports/[id]` (200/404)
  - `PATCH /api/admin/reports/[id]` (200/400/404)
  - `DELETE /api/admin/reports/[id]` (200/400/404)
  - `POST /api/admin/reports/[id]/run` (200/400/404)

- [ ] **Step 1: 创建 `platform/src/app/api/admin/reports/route.ts`**

```ts
import { NextRequest, NextResponse } from "next/server";
import { CronExpressionParser } from "cron-parser";
import { promises as fs } from "fs";
import path from "path";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CronExpressionParser } from "cron-parser"; // 已有, 仅用于验证
import { REPORT_TYPES } from "@/lib/report-types";
import { validateReportParams } from "@/lib/report-params";
import { JobManager } from "@/lib/job-manager";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const me = await requirePermission("report:config");
  const url = new URL(req.url);
  const type = url.searchParams.get("type");
  const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10));
  const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") ?? "20", 10)));
  const skip = (page - 1) * limit;

  const where = {
    taskName: "report",
    ...(type ? { params: { path: ["type"], equals: type } } : {}),
  };

  const [jobs, total] = await Promise.all([
    prisma.collectionJob.findMany({
      where,
      orderBy: { id: "desc" },
      skip,
      take: limit,
      include: { /* 不需要关联 user */ },
    }),
    prisma.collectionJob.count({ where }),
  ]);

  // 把 createdBy 查出来
  const createdByIds = Array.from(new Set(jobs.map(j => /* createdById 暂未存 */ 0).filter(Boolean)));
  const userMap = new Map<number, { id: number; username: string }>();
  if (createdByIds.length) {
    const users = await prisma.user.findMany({
      where: { id: { in: createdByIds } },
      select: { id: true, username: true },
    });
    for (const u of users) userMap.set(u.id, u);
  }

  return NextResponse.json({
    jobs: jobs.map(j => toSummary(j, userMap.get(/* j.createdById */ 0)!)),
    total,
  });
}

export async function POST(req: NextRequest) {
  const me = await requirePermission("report:config");
  const body = (await req.json().catch(() => null)) as {
    type?: string;
    cron?: string;
    params?: unknown;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  const type = body.type;
  if (!type || !REPORT_TYPES.includes(type as any)) {
    return NextResponse.json({ error: "unknown report type" }, { status: 400 });
  }
  const cron = body.cron;
  if (typeof cron !== "string" || cron.length === 0 || cron.length > 100) {
    return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
  }
  try {
    CronExpressionParser.parse(cron);
  } catch {
    return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
  }

  const validated = validateReportParams(type as any, body.params);
  if (!validated.ok) {
    return NextResponse.json({ error: "invalid params", field: validated.field }, { status: 400 });
  }

  // watchlist_snapshot ownerUserId 必须存在
  if (type === "watchlist_snapshot" && validated.value.ownerUserId) {
    const u = await prisma.user.findUnique({ where: { id: parseInt(validated.value.ownerUserId, 10) } });
    if (!u) {
      return NextResponse.json({ error: "owner not found" }, { status: 400 });
    }
  }

  // market_summary date 必须 ≤ 今日 (Asia/Shanghai)
  if (type === "market_summary" && validated.value.date) {
    const tzOffset = 8 * 60;
    const today = new Date(Date.now() + tzOffset * 60_000).toISOString().slice(0, 10);
    if (validated.value.date > today) {
      return NextResponse.json({ error: "date cannot be in the future" }, { status: 400 });
    }
  }

  const job = await prisma.collectionJob.create({
    data: {
      taskName: "report",
      trigger: "scheduled",
      status: "pending",
      cron,
      scheduledAt: CronExpressionParser.parse(cron).next().toDate(),
      params: validated.value as any,
    },
  });

  return NextResponse.json({ job: toRecord(job) }, { status: 201 });
}

function toRecord(row: any) {
  return {
    id: row.id,
    taskName: row.taskName,
    type: (row.params as any)?.type ?? null,
    status: row.status,
    trigger: row.trigger,
    cron: row.cron,
    params: row.params,
    artifactPath: row.artifactPath,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
    error: row.error,
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toSummary(row: any, createdBy: { id: number; username: string } | null) {
  return {
    ...toRecord(row),
    createdBy,
  };
}
```

注: `createdBy` 字段当前 schema 没存. v1 简化为始终 `null`. 在 T6 admin UI 里展示时 "—" 即可. T10 后续可加 `createdById` 列.

修正: 删除上文中标记为 TODO 的 `createdBy` 查询逻辑, 直接返回 `null`:

```ts
function toSummary(row: any) {
  return { ...toRecord(row), createdBy: null };
}
```

- [ ] **Step 2: 创建 `platform/src/app/api/admin/reports/[id]/route.ts`**

```ts
import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CronExpressionParser } from "cron-parser";
import { REPORT_TYPES } from "@/lib/report-types";
import { validateReportParams } from "@/lib/report-params";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("report:config");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }
  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json({ job: toRecord(job) });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("report:config");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (job.status === "running") {
    return NextResponse.json({ error: "cannot modify running job" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { cron?: string; params?: unknown } | null;
  if (!body || (body.cron === undefined && body.params === undefined)) {
    return NextResponse.json({ error: "cron or params required" }, { status: 400 });
  }

  const data: any = {};
  if (body.cron !== undefined) {
    if (typeof body.cron !== "string" || body.cron.length === 0 || body.cron.length > 100) {
      return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
    }
    try {
      CronExpressionParser.parse(body.cron);
    } catch {
      return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
    }
    data.cron = body.cron;
    data.scheduledAt = CronExpressionParser.parse(body.cron).next().toDate();
  }
  if (body.params !== undefined) {
    const type = (job.params as any)?.type;
    if (!type || !REPORT_TYPES.includes(type)) {
      return NextResponse.json({ error: "stored params invalid" }, { status: 400 });
    }
    const validated = validateReportParams(type, body.params);
    if (!validated.ok) {
      return NextResponse.json({ error: "invalid params", field: validated.field }, { status: 400 });
    }
    if (type === "watchlist_snapshot" && validated.value.ownerUserId) {
      const u = await prisma.user.findUnique({ where: { id: parseInt(validated.value.ownerUserId, 10) } });
      if (!u) return NextResponse.json({ error: "owner not found" }, { status: 400 });
    }
    if (type === "market_summary" && validated.value.date) {
      const tzOffset = 8 * 60;
      const today = new Date(Date.now() + tzOffset * 60_000).toISOString().slice(0, 10);
      if (validated.value.date > today) {
        return NextResponse.json({ error: "date cannot be in the future" }, { status: 400 });
      }
    }
    data.params = validated.value;
  }

  const updated = await prisma.collectionJob.update({ where: { id }, data });
  return NextResponse.json({ job: toRecord(updated) });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("report:config");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (job.status === "running") {
    return NextResponse.json({ error: "cannot delete running job" }, { status: 400 });
  }

  // 物理删除 artifactPath 文件
  if (job.artifactPath) {
    try {
      await fs.unlink(job.artifactPath);
    } catch {
      // 文件已不存在, 忽略
    }
  }

  await prisma.collectionJob.delete({ where: { id } });
  return NextResponse.json({ deleted: true });
}

function toRecord(row: any) {
  return {
    id: row.id,
    taskName: row.taskName,
    type: (row.params as any)?.type ?? null,
    status: row.status,
    trigger: row.trigger,
    cron: row.cron,
    params: row.params,
    artifactPath: row.artifactPath,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
    error: row.error,
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
```

- [ ] **Step 3: 创建 `platform/src/app/api/admin/reports/[id]/run/route.ts`**

```ts
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { JobManager } from "@/lib/job-manager";

export const runtime = "nodejs";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("report:config");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (job.status === "running") {
    return NextResponse.json({ error: "already running" }, { status: 400 });
  }

  // 复制 params 到新 job, 触发
  const triggered = await JobManager.getInstance().triggerManual("report", job.params ?? undefined);
  return NextResponse.json({ job: triggered });
}
```

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 5: Curl 矩阵**

```bash
cd platform
# 确保 dev server 在跑
npm run dev > /tmp/dev.log 2>&1 &
sleep 8

# 登录 admin
curl -s -c /tmp/c-admin.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"admin","password":"admin"}'

# T4 测试 1: POST 创建 stock_research 调度
curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  --data-binary '{"type":"stock_research","cron":"*/2 * * * *","params":{"codes":["000001"]}}'
# 期望: 201, 含 job

# T4 测试 2: POST 错误 type
curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  --data-binary '{"type":"nonsense","cron":"*/2 * * * *","params":{}}'
# 期望: 400 unknown report type

# T4 测试 3: POST 错误 cron
curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  --data-binary '{"type":"stock_research","cron":"not-cron","params":{"codes":["000001"]}}'
# 期望: 400 invalid cron expression

# T4 测试 4: POST codes 越界
curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  --data-binary '{"type":"stock_research","cron":"*/2 * * * *","params":{"codes":[]}}'
# 期望: 400 invalid params field=codes

# T4 测试 5: GET 列表
curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports?type=stock_research"
# 期望: 200, 含 jobs[]

# T4 测试 6: GET [id]
ID=$(curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports?limit=1" | python -c "import sys,json; print(json.load(sys.stdin)['jobs'][0]['id'])")
curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports/$ID"
# 期望: 200 含 job

# T4 测试 7: PATCH cron
curl -s -b /tmp/c-admin.txt -X PATCH "http://localhost:9001/api/admin/reports/$ID" \
  -H "Content-Type: application/json" \
  --data-binary '{"cron":"*/5 * * * *"}'
# 期望: 200

# T4 测试 8: PATCH params
curl -s -b /tmp/c-admin.txt -X PATCH "http://localhost:9001/api/admin/reports/$ID" \
  -H "Content-Type: application/json" \
  --data-binary '{"params":{"codes":["000002"]}}'
# 期望: 200

# T4 测试 9: POST /run
curl -s -b /tmp/c-admin.txt -X POST "http://localhost:9001/api/admin/reports/$ID/run"
# 期望: 200 含新 jobId (triggered.id != ID)

# T4 测试 10: viewer 调 admin (权限)
curl -s -c /tmp/c-viewer.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  --data-binary '{"username":"viewer","password":"viewer"}'
curl -s -b /tmp/c-viewer.txt "http://localhost:9001/api/admin/reports"
# 期望: 500 (requirePermission 抛, Phase 8 carryover)

# T4 测试 11: DELETE
# 等上一步 trigger 的 job 完成 (至少 30s)
sleep 35
TRIGGERED=$(curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports?limit=1" | python -c "import sys,json; print(json.load(sys.stdin)['jobs'][0]['id'])")
curl -s -b /tmp/c-admin.txt -X DELETE "http://localhost:9001/api/admin/reports/$TRIGGERED"
# 期望: 200 deleted:true
ls data/reports/2026-08/$TRIGGERED.* 2>/dev/null  # 期望: 文件不存在
```

Expected: 全部 PASS.

- [ ] **Step 6: Commit**

```bash
cd platform
git add src/app/api/admin/reports/
git commit -m "feat(reports): admin CRUD + run-now API routes (T4)"
```

---

### Task 5: 用户 API 路由 (3 个: 列表 / 详情 / 下载)

**Files:**
- Create: `platform/src/app/api/reports/route.ts`
- Create: `platform/src/app/api/reports/[id]/route.ts`
- Create: `platform/src/app/api/reports/[id]/download/route.ts`

**Interfaces:**
- Consumes: T1 schema, T3 `JobManager`, `requirePermission("report:export")`
- Produces:
  - `GET /api/reports` (200 + ReportSummary[] 不含 params)
  - `GET /api/reports/[id]` (200/404)
  - `GET /api/reports/[id]/download` (200 流式 + 404)

- [ ] **Step 1: 创建 `platform/src/app/api/reports/route.ts`**

```ts
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  await requirePermission("report:export");
  const url = new URL(req.url);
  const type = url.searchParams.get("type");
  const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10));
  const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") ?? "20", 10)));
  const skip = (page - 1) * limit;

  const where = {
    taskName: "report",
    status: "done",    // 仅显示已成功生成
    ...(type ? { params: { path: ["type"], equals: type } } : {}),
  };

  const [jobs, total] = await Promise.all([
    prisma.collectionJob.findMany({ where, orderBy: { id: "desc" }, skip, take: limit }),
    prisma.collectionJob.count({ where }),
  ]);

  return NextResponse.json({
    reports: jobs.map(toSummary),
    total,
  });
}

function toSummary(row: any) {
  return {
    id: row.id,
    type: (row.params as any)?.type ?? null,
    status: row.status,
    cron: row.cron,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
    error: row.error,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
```

- [ ] **Step 2: 创建 `platform/src/app/api/reports/[id]/route.ts`**

```ts
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("report:export");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report" || job.status !== "done") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  return NextResponse.json({
    report: {
      id: job.id,
      type: (job.params as any)?.type ?? null,
      status: job.status,
      cron: job.cron,
      artifactSize: job.artifactSize,
      artifactMime: job.artifactMime,
      error: job.error,
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
      createdAt: job.createdAt.toISOString(),
    },
  });
}
```

- [ ] **Step 3: 创建 `platform/src/app/api/reports/[id]/download/route.ts`**

```ts
import { NextRequest, NextResponse } from "next/server";
import { promises as fs, createReadStream } from "fs";
import path from "path";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("report:export");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report" || job.status !== "done" || !job.artifactPath) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const ext = path.extname(job.artifactPath).slice(1).toLowerCase();
  let targetPath = job.artifactPath;
  let targetMime = job.artifactMime ?? "application/octet-stream";
  let targetSize = job.artifactSize ?? 0;

  // screener_result: 优先 xlsx (若 Accept 或 ?format=xlsx)
  const url = new URL(req.url);
  const formatQuery = url.searchParams.get("format");
  const accept = req.headers.get("accept") ?? "";
  if (ext === "csv" && (formatQuery === "xlsx" || accept.includes("spreadsheetml.sheet"))) {
    const xlsxPath = job.artifactPath.replace(/\.csv$/, ".xlsx");
    try {
      const stat = await fs.stat(xlsxPath);
      targetPath = xlsxPath;
      targetMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      targetSize = stat.size;
    } catch {
      if (formatQuery === "xlsx") {
        return NextResponse.json({ error: "xlsx not available" }, { status: 400 });
      }
      // Accept 协商但 xlsx 缺失 → fallback csv
    }
  }

  // 文件存在性
  try {
    const stat = await fs.stat(targetPath);
    targetSize = stat.size;
  } catch {
    return NextResponse.json({ error: "artifact missing" }, { status: 404 });
  }

  const filename = `${id}.${path.extname(targetPath).slice(1)}`;
  const stream = createReadStream(targetPath);
  // @ts-ignore — NextResponse 接受 NodeJS.ReadStream as body
  return new NextResponse(stream as any, {
    status: 200,
    headers: {
      "Content-Type": targetMime,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Content-Length": String(targetSize),
    },
  });
}
```

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 5: Curl 矩阵**

```bash
# 假设 dev server 在跑 + admin 已登录

# 创建并触发一个 report
ID=$(curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  --data-binary '{"type":"stock_research","cron":"*/1 * * * *","params":{"codes":["000001"]}}' \
  | python -c "import sys,json; print(json.load(sys.stdin)['job']['id'])")

# 等 70s 让 cron 触发 + 跑完
sleep 75

# T5 测试 1: viewer 调 GET /api/reports
curl -s -b /tmp/c-viewer.txt "http://localhost:9001/api/reports?type=stock_research"
# 期望: 200 含 reports[] (至少 1 条 done)

# T5 测试 2: viewer 调 GET /api/reports/[id]
curl -s -b /tmp/c-viewer.txt "http://localhost:9001/api/reports/$ID"
# 期望: 200 含 report

# T5 测试 3: viewer 下载
curl -s -b /tmp/c-viewer.txt -o /tmp/dl.pdf "http://localhost:9001/api/reports/$ID/download"
file /tmp/dl.pdf
# 期望: "PDF document"

# T5 测试 4: 下载不存在 id
curl -s -b /tmp/c-viewer.txt -o /dev/null -w "%{http_code}" "http://localhost:9001/api/reports/9999999/download"
# 期望: 404

# T5 测试 5: screener_result 触发后下载 xlsx (Accept 协商)
SID=$(curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  --data-binary '{"type":"screener_result","cron":"*/1 * * * *","params":{"query":{}}}' \
  | python -c "import sys,json; print(json.load(sys.stdin)['job']['id'])")
sleep 75
curl -s -b /tmp/c-viewer.txt -H "Accept: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" \
  -o /tmp/dl.xlsx "http://localhost:9001/api/reports/$SID/download"
file /tmp/dl.xlsx
# 期望: "Microsoft Excel" 或 "Zip archive" (xlsx 是 zip)
```

- [ ] **Step 6: Commit**

```bash
cd platform
git add src/app/api/reports/
git commit -m "feat(reports): user list/detail/download API routes (T5)"
```

---

### Task 6: `/admin/reports` UI (admin 配置页)

**Files:**
- Create: `platform/src/app/(dashboard)/admin/reports/page.tsx`
- Create: `platform/src/app/(dashboard)/admin/reports/SchedulesPage.tsx`
- Create: `platform/src/app/(dashboard)/admin/reports/ScheduleFormModal.tsx`

**Interfaces:**
- Consumes: T1 types, T4 API (POST/GET/PATCH/DELETE/POST run), `useState`/`useEffect`/`useRouter` from antd/next
- Produces: 列表 + 操作 + Modal (4 种 type conditional 表单)

- [ ] **Step 1: 创建 `platform/src/app/(dashboard)/admin/reports/page.tsx`**

```tsx
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { SchedulesPage } from "./SchedulesPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("report:config")) redirect("/dashboard");
  return <SchedulesPage />;
}
```

- [ ] **Step 2: 创建 `platform/src/app/(dashboard)/admin/reports/SchedulesPage.tsx`**

```tsx
"use client";
import { useEffect, useState } from "react";
import {
  Button,
  Card,
  Form,
  Popconfirm,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { ScheduleFormModal } from "./ScheduleFormModal";
import { REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

interface JobRow {
  id: number;
  type: ReportType;
  status: string;
  cron: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
  error: string | null;
  scheduledAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export function SchedulesPage() {
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<JobRow | null>(null);
  const [creating, setCreating] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/reports?limit=100");
      const data = await res.json();
      setJobs(data.jobs ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  async function onDelete(id: number) {
    const res = await fetch(`/api/admin/reports/${id}`, { method: "DELETE" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      message.error(err.error ?? "删除失败");
      return;
    }
    message.success("已删除");
    void load();
  }

  async function onRun(id: number) {
    const res = await fetch(`/api/admin/reports/${id}/run`, { method: "POST" });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      message.error(err.error ?? "触发失败");
      return;
    }
    message.success("已入队");
  }

  const columns: ColumnsType<JobRow> = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "类型",
      dataIndex: "type",
      render: (t: ReportType) => <Tag color="blue">{REPORT_TYPE_LABEL[t] ?? t}</Tag>,
    },
    { title: "Cron", dataIndex: "cron", render: (c) => c ?? "—" },
    {
      title: "状态",
      dataIndex: "status",
      render: (s) => (
        <Tag color={s === "done" ? "green" : s === "failed" ? "red" : "default"}>
          {s === "done" ? "已完成" : s === "failed" ? "失败" : s === "running" ? "运行中" : "待执行"}
        </Tag>
      ),
    },
    {
      title: "产物大小",
      dataIndex: "artifactSize",
      render: (s) => (s ? `${(s / 1024).toFixed(1)} KB` : "—"),
    },
    {
      title: "操作",
      render: (_, row) => (
        <Space>
          <Button size="small" onClick={() => setEditing(row)}>编辑</Button>
          <Popconfirm title="立即跑一次?" onConfirm={() => onRun(row.id)}>
            <Button size="small">立即跑</Button>
          </Popconfirm>
          <Popconfirm title="删除该调度与产物?" onConfirm={() => onDelete(row.id)}>
            <Button size="small" danger>删除</Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Card
      title={<Typography.Title level={4} style={{ margin: 0 }}>报告调度</Typography.Title>}
      extra={<Button type="primary" onClick={() => setCreating(true)}>新建调度</Button>}
    >
      <Table rowKey="id" dataSource={jobs} columns={columns} loading={loading} pagination={{ pageSize: 20 }} />

      {(creating || editing) && (
        <ScheduleFormModal
          editing={editing}
          onClose={() => { setCreating(false); setEditing(null); }}
          onSaved={() => { setCreating(false); setEditing(null); void load(); }}
        />
      )}
    </Card>
  );
}
```

- [ ] **Step 3: 创建 `platform/src/app/(dashboard)/admin/reports/ScheduleFormModal.tsx`**

```tsx
"use client";
import { useEffect, useState } from "react";
import {
  Button,
  DatePicker,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  message,
} from "antd";
import { CronExpressionParser } from "cron-parser";
import { REPORT_TYPES, REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

interface Props {
  editing: { id: number; type: ReportType; cron: string | null; params: any } | null;
  onClose: () => void;
  onSaved: () => void;
}

const CODE_RE = /^[0-9]{6}$/;

export function ScheduleFormModal({ editing, onClose, onSaved }: Props) {
  const [type, setType] = useState<ReportType>(editing?.type ?? "stock_research");
  const [cron, setCron] = useState(editing?.cron ?? "0 9 * * *");
  const [codes, setCodes] = useState<string[]>(editing?.params?.codes ?? []);
  const [query, setQuery] = useState<string>(
    editing?.params?.query ? JSON.stringify(editing.params.query, null, 2) : "{}",
  );
  const [ownerMode, setOwnerMode] = useState<"all" | "specific">(
    editing?.params?.ownerUserId ? "specific" : "all",
  );
  const [ownerUserId, setOwnerUserId] = useState<string | undefined>(editing?.params?.ownerUserId);
  const [dateMode, setDateMode] = useState<"yesterday" | "specific">(
    editing?.params?.date ? "specific" : "yesterday",
  );
  const [date, setDate] = useState<string | undefined>(editing?.params?.date);
  const [saving, setSaving] = useState(false);

  // cron 校验
  let cronError: string | null = null;
  if (!editing) {
    try {
      CronExpressionParser.parse(cron);
    } catch {
      cronError = "cron 表达式无效";
    }
  }

  // type 锁定在编辑模式
  const typeLocked = !!editing;

  async function save() {
    if (cronError) {
      message.error(cronError ?? "");
      return;
    }
    setSaving(true);

    const params: any = { type };
    if (type === "stock_research") {
      if (codes.length === 0 || codes.length > 10) {
        message.error("请选 1-10 个股票代码");
        setSaving(false);
        return;
      }
      if (!codes.every(c => CODE_RE.test(c))) {
        message.error("代码必须是 6 位数字");
        setSaving(false);
        return;
      }
      params.codes = codes;
    } else if (type === "screener_result") {
      try {
        params.query = JSON.parse(query);
      } catch {
        message.error("query 必须是合法 JSON");
        setSaving(false);
        return;
      }
    } else if (type === "watchlist_snapshot") {
      if (ownerMode === "specific") {
        if (!ownerUserId) {
          message.error("请指定用户");
          setSaving(false);
          return;
        }
        params.ownerUserId = ownerUserId;
      }
    } else if (type === "market_summary") {
      if (dateMode === "specific") {
        if (!date) {
          message.error("请选日期");
          setSaving(false);
          return;
        }
        params.date = date;
      }
    }

    try {
      const url = editing ? `/api/admin/reports/${editing.id}` : "/api/admin/reports";
      const method = editing ? "PATCH" : "POST";
      const body: any = { params };
      if (!editing) body.cron = cron;
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        message.error(err.error ?? "保存失败");
        setSaving(false);
        return;
      }
      message.success("已保存");
      onSaved();
    } catch (e) {
      message.error("网络错误");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={editing ? "编辑调度" : "新建调度"}
      onCancel={onClose}
      onOk={save}
      confirmLoading={saving}
      okText="保存"
      cancelText="取消"
      width={640}
    >
      <Form layout="vertical">
        <Form.Item label="报告类型" required>
          <Select
            value={type}
            onChange={setType}
            options={REPORT_TYPES.map(t => ({ value: t, label: REPORT_TYPE_LABEL[t] }))}
            disabled={typeLocked}
          />
        </Form.Item>

        <Form.Item label="Cron 表达式" required help={cronError ?? "5 字段: 分 时 日 月 周"}>
          <Input value={cron} onChange={e => setCron(e.target.value)} disabled={!!editing} />
        </Form.Item>

        {type === "stock_research" && (
          <Form.Item label="股票代码" required help="1-10 个, 6 位数字">
            <Select
              mode="tags"
              value={codes}
              onChange={(v) => setCodes(v as string[])}
              maxCount={10}
              placeholder="例: 000001, 600519"
            />
          </Form.Item>
        )}

        {type === "screener_result" && (
          <Form.Item label="Screener Query (JSON)" required>
            <Input.TextArea
              value={query}
              onChange={e => setQuery(e.target.value)}
              rows={6}
              placeholder='{"industry": "银行"}'
            />
          </Form.Item>
        )}

        {type === "watchlist_snapshot" && (
          <>
            <Form.Item label="范围">
              <Radio.Group value={ownerMode} onChange={e => setOwnerMode(e.target.value)}>
                <Radio value="all">全部用户</Radio>
                <Radio value="specific">指定用户</Radio>
              </Radio.Group>
            </Form.Item>
            {ownerMode === "specific" && (
              <Form.Item label="用户 ID" required>
                <Input value={ownerUserId ?? ""} onChange={e => setOwnerUserId(e.target.value)} />
              </Form.Item>
            )}
          </>
        )}

        {type === "market_summary" && (
          <>
            <Form.Item label="目标日期">
              <Radio.Group value={dateMode} onChange={e => setDateMode(e.target.value)}>
                <Radio value="yesterday">昨日</Radio>
                <Radio value="specific">指定日期</Radio>
              </Radio.Group>
            </Form.Item>
            {dateMode === "specific" && (
              <Form.Item label="日期" required>
                <DatePicker
                  onChange={(d) => setDate(d ? d.format("YYYY-MM-DD") : undefined)}
                  disabledDate={(d) => d.isAfter(new Date(), "day")}
                />
              </Form.Item>
            )}
          </>
        )}
      </Form>
    </Modal>
  );
}
```

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 5: 页面 smoke**

```bash
cd platform
# dev server 应仍在跑
# 用 admin cookie GET /admin/reports
curl -s -b /tmp/c-admin.txt -o /tmp/admin-reports.html -w "%{http_code}\n" "http://localhost:9001/admin/reports"
# 期望: 200

# 用 viewer cookie (无 report:config 权限) 应 redirect
curl -s -b /tmp/c-viewer.txt -o /dev/null -w "%{http_code}\n" "http://localhost:9001/admin/reports"
# 期望: 307
```

- [ ] **Step 6: Commit**

```bash
cd platform
git add src/app/(dashboard)/admin/reports/
git commit -m "feat(reports): /admin/reports config UI (T6)"
```

---

### Task 7: `/reports` UI (浏览页)

**Files:**
- Create: `platform/src/app/(dashboard)/reports/page.tsx`
- Create: `platform/src/app/(dashboard)/reports/ReportsBrowsePage.tsx`

**Interfaces:**
- Consumes: T5 API (`/api/reports`, `/api/reports/[id]/download`)
- Produces: 列表 + Tab (按 type) + 下载按钮

- [ ] **Step 1: 创建 `platform/src/app/(dashboard)/reports/page.tsx`**

```tsx
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { ReportsBrowsePage } from "./ReportsBrowsePage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <ReportsBrowsePage />;
}
```

- [ ] **Step 2: 创建 `platform/src/app/(dashboard)/reports/ReportsBrowsePage.tsx`**

```tsx
"use client";
import { useEffect, useState } from "react";
import { Card, Table, Tabs, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { REPORT_TYPES, REPORT_TYPE_LABEL, REPORT_TYPE_MIME } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

interface ReportRow {
  id: number;
  type: ReportType;
  status: string;
  artifactSize: number | null;
  artifactMime: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export function ReportsBrowsePage() {
  const [tab, setTab] = useState<string>("all");
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const url = tab === "all"
        ? "/api/reports?limit=100"
        : `/api/reports?type=${tab}&limit=100`;
      const res = await fetch(url);
      const data = await res.json();
      setRows(data.reports ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [tab]);

  const columns: ColumnsType<ReportRow> = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "类型",
      dataIndex: "type",
      render: (t: ReportType) => <Tag color="blue">{REPORT_TYPE_LABEL[t] ?? t}</Tag>,
    },
    {
      title: "大小",
      dataIndex: "artifactSize",
      render: (s) => (s ? `${(s / 1024).toFixed(1)} KB` : "—"),
    },
    {
      title: "完成时间",
      dataIndex: "finishedAt",
      render: (t) => (t ? new Date(t).toLocaleString("zh-CN") : "—"),
    },
    {
      title: "下载",
      render: (_, row) => {
        if (!row.artifactSize) return "—";
        const isCsv = row.artifactMime?.includes("csv");
        const isXlsx = row.artifactMime?.includes("spreadsheetml");
        const isPdf = row.artifactMime?.includes("pdf");
        return (
          <div style={{ display: "flex", gap: 8 }}>
            <a href={`/api/reports/${row.id}/download`} target="_blank" rel="noopener">
              {isPdf ? "下载 PDF" : isXlsx ? "下载 XLSX" : isCsv ? "下载 CSV" : "下载"}
            </a>
            {isCsv && row.type === "screener_result" && (
              <a href={`/api/reports/${row.id}/download?format=xlsx`} target="_blank" rel="noopener">
                下载 XLSX
              </a>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <Card title={<Typography.Title level={4} style={{ margin: 0 }}>报告中心</Typography.Title>}>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: "all", label: "全部" },
          ...REPORT_TYPES.map(t => ({ key: t, label: REPORT_TYPE_LABEL[t] })),
        ]}
      />
      <Table rowKey="id" dataSource={rows} columns={columns} loading={loading} pagination={{ pageSize: 20 }} />
    </Card>
  );
}
```

- [ ] **Step 3: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 4: 页面 smoke**

```bash
curl -s -b /tmp/c-admin.txt -o /tmp/reports.html -w "%{http_code}\n" "http://localhost:9001/reports"
# 期望: 200

curl -s -b /tmp/c-viewer.txt -o /tmp/reports-viewer.html -w "%{http_code}\n" "http://localhost:9001/reports"
# 期望: 200 (viewer 也有 report:export 权限)

# 检查 viewer 渲染的 HTML 含 "下载" 或 4 个 type Tab
grep -c "下载" /tmp/reports-viewer.html
# 期望: ≥ 1
```

- [ ] **Step 5: Commit**

```bash
cd platform
git add src/app/(dashboard)/reports/
git commit -m "feat(reports): /reports browse UI (T7)"
```

---

### Task 8: 菜单项 + 端到端 E2E + 状态清理

**Files:**
- Modify: `platform/src/app/(dashboard)/DashboardShell.tsx:17-27`

**Interfaces:**
- Consumes: 既有 `MENU_ITEMS` 数组 + perm 过滤
- Produces: 新增 `/admin/reports` 菜单项 (perm: report:config)

- [ ] **Step 1: 改 DashboardShell.tsx 加 /admin/reports 菜单项**

修改 `platform/src/app/(dashboard)/DashboardShell.tsx`:

```tsx
// line 3-12 加 ScheduleOutlined import:
import {
  DatabaseOutlined,
  FilterOutlined,
  LineChartOutlined,
  FundProjectionScreenOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  CloudDownloadOutlined,
  TeamOutlined,
  ScheduleOutlined,
} from "@ant-design/icons";

// line 17-27 MENU_ITEMS 数组, 在 /users 之后加:
const MENU_ITEMS = [
  { key: "/dashboard", icon: <LineChartOutlined />, label: <Link href="/dashboard">概览</Link> },
  { key: "/data", icon: <DatabaseOutlined />, label: <Link href="/data">数据浏览</Link>, perm: "data:read" },
  { key: "/screener", icon: <FilterOutlined />, label: <Link href="/screener">选股器</Link>, perm: "screener:run" },
  { key: "/backtest", icon: <FundProjectionScreenOutlined />, label: <Link href="/backtest">回测</Link>, perm: "backtest:run" },
  { key: "/factors", icon: <LineChartOutlined />, label: <Link href="/factors">因子分析</Link>, perm: "factor:run" },
  { key: "/realtime", icon: <ThunderboltOutlined />, label: <Link href="/realtime">实时行情</Link>, perm: "realtime:read" },
  { key: "/jobs", icon: <CloudDownloadOutlined />, label: <Link href="/jobs">采集管理</Link>, perm: "job:run" },
  { key: "/users", icon: <TeamOutlined />, label: <Link href="/users">用户管理</Link>, perm: "admin:user" },
  { key: "/reports", icon: <FileTextOutlined />, label: <Link href="/reports">报告中心</Link>, perm: "report:export" },
  { key: "/admin/reports", icon: <ScheduleOutlined />, label: <Link href="/admin/reports">报告调度</Link>, perm: "report:config" },
];
```

- [ ] **Step 2: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0.

- [ ] **Step 3: 视觉浏览器手测 (无 headless, 走 curl smoke)**

```bash
# admin: 应看到 "报告中心" + "报告调度" 两项
curl -s -b /tmp/c-admin.txt http://localhost:9001/dashboard | grep -o "报告中心\|报告调度"
# 期望: 两项都在

# viewer: 应只看到 "报告中心" (无 admin:config 权限)
curl -s -b /tmp/c-viewer.txt http://localhost:9001/dashboard | grep -o "报告中心\|报告调度"
# 期望: 仅 "报告中心"
```

- [ ] **Step 4: 端到端 E2E (8 步)**

```bash
# Step 1: admin 登录 (前面已做, 略)

# Step 2: 建 4 个调度 (cron=每分钟)
for type in stock_research screener_result watchlist_snapshot market_summary; do
  case "$type" in
    stock_research) PAYLOAD='{"type":"stock_research","cron":"* * * * *","params":{"codes":["000001"]}}' ;;
    screener_result) PAYLOAD='{"type":"screener_result","cron":"* * * * *","params":{"query":{}}}' ;;
    watchlist_snapshot) PAYLOAD='{"type":"watchlist_snapshot","cron":"* * * * *","params":{}}' ;;
    market_summary) PAYLOAD='{"type":"market_summary","cron":"* * * * *","params":{}}' ;;
  esac
  curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
    -H "Content-Type: application/json" \
    --data-binary "$PAYLOAD"
  echo
done

# Step 3: 等 70s, 期望 4 个都 succeeded (status=done)
sleep 75

# Step 4: viewer 登录 (前面已做) + 列出报告
curl -s -b /tmp/c-viewer.txt "http://localhost:9001/api/reports?limit=100" | python -m json.tool | head -50
# 期望: reports[] ≥ 4 项

# Step 5: 下载每个
for id in $(curl -s -b /tmp/c-viewer.txt "http://localhost:9001/api/reports?limit=100" | python -c "import sys,json; [print(r['id']) for r in json.load(sys.stdin)['reports']]"); do
  curl -s -b /tmp/c-viewer.txt -o /tmp/r$id.bin "http://localhost:9001/api/reports/$id/download"
  echo "id=$id: $(file /tmp/r$id.bin)"
done
# 期望: file 类型正确 (PDF / CSV / XLSX)

# Step 6: viewer 调 admin API (期望 500)
curl -s -b /tmp/c-viewer.txt "http://localhost:9001/api/admin/reports" -o /dev/null -w "%{http_code}\n"
# 期望: 500

# Step 7: 删除所有调度 (admin)
for id in $(curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports?limit=100" | python -c "import sys,json; [print(r['id']) for r in json.load(sys.stdin)['jobs']]"); do
  curl -s -b /tmp/c-admin.txt -X DELETE "http://localhost:9001/api/admin/reports/$id"
  echo
done

# Step 8: 验证清理
ls data/reports/2026-08/*.pdf data/reports/2026-08/*.csv data/reports/2026-08/*.xlsx 2>/dev/null | wc -l
# 期望: 0
mysql -u root -pAdmin909217 stock_platform -e "SELECT COUNT(*) FROM CollectionJob WHERE taskName='report'"
# 期望: 0
```

Expected: 全部 PASS.

- [ ] **Step 5: Commit**

```bash
cd platform
git add src/app/(dashboard)/DashboardShell.tsx
git commit -m "feat(reports): /admin/reports menu entry + E2E (T8)"
```

---

## Self-Review

### 1. Spec coverage

| Spec §                          | Task |
|---------------------------------|------|
| §2.1 schema 4 列 + 索引          | T1   |
| §2.3 permissions                | T1   |
| §2.4 params schemas (4 种)       | T1   |
| §3.1 admin API (6 个)           | T4   |
| §3.2 user API (3 个)            | T5   |
| §3.3 ReportSummary 类型         | T1 + T4 + T5 |
| §3.4 错误码矩阵                  | T4 + T5 |
| §4.1 /reports 页面              | T7   |
| §4.1 /admin/reports 页面        | T6   |
| §4.2 菜单项                      | T8   |
| §4.3 权限码语义                  | T1 + T8 |
| §5 Python 脚本 (4 render_*)      | T2   |
| §6 测试矩阵                      | T1-T8 (每 task 末尾 curl) |
| §10 验收清单                     | T8 E2E 覆盖 |

### 2. Placeholder scan

- "TBD" / "TODO" / "FIXME" / "implement later": 0 个
- "add validation" / "handle edge cases": 0 个
- "similar to" / "see Task N": 0 个 (每个 task 独立完整)

### 3. Type consistency

- `ReportType` union 在 T1 定义, T2 (Python 不会用, 但注释里用), T4-T7 (API/UI) 一致
- `ReportSummary` 与 `ReportSummaryWithParams` 在 T1 定义, T4/T5 使用
- `validateReportParams` 签名 T1 定义 → T4/T6 使用
- `JobManager.triggerManual(taskName, params?)` 签名 T3 扩展 → T4 使用
- `REPORT_TYPES` / `REPORT_TYPE_LABEL` 在 `report-types.ts` 定义 → T6/T7 使用

唯一跨语言点: Python 端 `report_type` 字符串与 TS 端 `ReportType` 字符串值必须严格一致 (`stock_research` / `screener_result` / `watchlist_snapshot` / `market_summary`). 在 Python 脚本注释里写明约束, T2 review 时核对.

### 4. Risks identified during writing

1. **NextResponse + Node ReadStream 类型问题**: T5 Step 3 用 `// @ts-ignore` 绕过 TS 错误. 若 strict mode 不接受, 改用 `new Response(stream as any, ...)`. 实施时若发现问题替代方案已明确.
2. **Python 字体文件未入库**: T2 Step 10 commit 注释说明, 实施时需手工放置或加下载脚本 (后续 phase 处理). 否则 Python 启动会立即 fail-fast.
3. **`createdById` schema 字段未加**: T4 简化返回 `null`, T6 UI 显示 "—". 不影响功能, 后续 phase 加列再升级.
4. **Python 中文字体版本**: Noto Sans CJK SC 的 OTF 文件名在不同 release 不同. 实施时用文件名 `NotoSansSC-Regular.otf`, 实际下载用 GitHub release `NotoSansCJKsc-Regular.otf` 重命名 (T2 Step 3 已说明).
5. **params WHERE 过滤 (Prisma JSON path)**: T4 Step 1 用 `params: { path: ["type"], equals: type }` 是 Prisma JSON 过滤语法, 需 Prisma 5+; 实际 schema 是 Prisma 5, OK. 若失败, 退化为全量 fetch + JS filter.
6. **Next 15 params Promise 解构**: T4/T5/T6 都用 `params: Promise<{ id: string }>`, 跟 Phase 10a 一致.

---

> **Plan complete.** 8 tasks total. Subagent-Driven (推荐) or Inline Execution?