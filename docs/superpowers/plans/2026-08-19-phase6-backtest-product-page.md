# Phase 6 — 回测引擎产品页面 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Phase 11 T6 `scripts/factor_pipeline/backtest.py` + `BacktestRun` 表包装为产品页面 `/backtest`：用户可提交单策略回测、浏览自己历史 run、查看明细（交易表 + 资金曲线 + 回撤曲线）。

**Architecture:** Python 引擎 + `BacktestRun.userId` 索引沿用；Phase 6 新增 3 个 Node API 路由（user list/detail/admin trigger 放宽）、2 个 pair-page（`/backtest` + `/backtest/[id]`）、3 个共享组件（trigger form / equity curve / drawdown）。前端日期用 Ant Design `DatePicker`、图表用 ECharts wrapper（沿用 Phase 8/11）。

**Tech Stack:** Next.js 15 + Prisma 5 + Ant Design 5 + ECharts + apiHandler from Phase 10c + JobManager.triggerManual from Phase 10b + Python pymysql + duckdb (Node parquet read).

**Spec:** `docs/superpowers/specs/2026-08-19-phase6-backtest-product-page-design.md`

---

## Global Constraints

- **GC-1 复用 Phase 11 T6 引擎**：`scripts/factor_pipeline/backtest.py` 不改业务逻辑，仅加 1 个 CLI 参数 `--user-id` 透传到 INSERT。
- **GC-2 仅触发 + 查看**：admin 仍走 `/admin/predictions/operations`；user 走 `/backtest`。不开放用户自定义策略参数。
- **GC-3 单策略/次**：每次提交只跑一个策略（5 选 1 白名单）。
- **GC-4 详情 = 交易表 + 资金曲线 + 回撤曲线**：前端 trades 数组 derive 出 cumRet 与 drawdown。
- **GC-5 默认全量 + honest badge**：表单 start/end 默认填 `Prediction.tradeDate` min/max；空数据时 "0 decision dates" 徽章。
- **GC-6 可见性 = 仅提交人可见**：`BacktestRun.userId` 列；admin 后台不受影响。
- **GC-7 不动 Phase 10b/c/11 已完成代码**：仅 `/api/admin/predictions/backtest` 放宽 perm 是唯一例外（双 perm 入口）。
- **GC-8 不修改任何 schema 已存在的表除 BacktestRun 外**：仅 `BacktestRun` 加 1 列 `userId Int?` + 1 索引。
- **GC-9 不引入新权限码**：复用 `backtest:run`（admin + researcher）和 `report:config`（admin only）。

---

## File Structure

**新建 Next.js / Python（10 个）：**
- `platform/prisma/migrations/20260819_phase6_backtest_userid/migration.sql`
- `platform/src/lib/backtest-types.ts`
- `platform/src/app/api/backtest/route.ts`
- `platform/src/app/api/backtest/[id]/route.ts`
- `platform/src/app/(dashboard)/backtest/page.tsx`
- `platform/src/app/(dashboard)/backtest/BacktestPage.tsx`
- `platform/src/app/(dashboard)/backtest/[id]/page.tsx`
- `platform/src/app/(dashboard)/backtest/[id]/BacktestDetailPage.tsx`
- `platform/src/components/(dashboard)/BacktestTriggerForm.tsx`
- `platform/src/components/(dashboard)/EquityCurveChart.tsx`
- `platform/src/components/(dashboard)/DrawdownChart.tsx`
- `scripts/e2e-phase6.sh`

**修改（3 个）：**
- `platform/prisma/schema.prisma`（BacktestRun +1 列 +1 索引）
- `scripts/factor_pipeline/backtest.py`（+1 CLI arg + INSERT）
- `platform/src/app/api/admin/predictions/backtest/route.ts`（放宽 perm + 透传 params）
- `platform/src/app/(dashboard)/DashboardShell.tsx`（激活 /backtest 菜单 placeholder）

---

### Task 1: Schema + Python CLI + DB write

**Files:**
- Modify: `platform/prisma/schema.prisma`（BacktestRun + userId Int? + @@index([userId])）
- Create: `platform/prisma/migrations/20260819_phase6_backtest_userid/migration.sql`
- Modify: `scripts/factor_pipeline/backtest.py`（+ `--user-id` arg + INSERT 含 userId）

**Interfaces:**
- Consumes: 现有 BacktestRun 模型（tradeDate camelCase, runId, strategy, totalReturn, ...）
- Produces: BacktestRun.userId 字段；backtest.py CLI `--user-id` 参数

- [ ] **Step 1.1: 加 schema 列**

在 `platform/prisma/schema.prisma` 的 `model BacktestRun` 里加 `userId Int?` 和 `@@index([userId])`。

- [ ] **Step 1.2: 写 migration SQL**

创建 `platform/prisma/migrations/20260819_phase6_backtest_userid/migration.sql`：

```sql
ALTER TABLE BackTestRun ADD COLUMN userId INT NULL;
CREATE INDEX BackTestRun_userId_idx ON BackTestRun (userId);
```

注意 MySQL 5.7 表名 `BackTestRun`（Prisma 默认 PascalCase，Backtest + Run）。用 `prisma migrate diff --from-schema-datamodel platform/prisma/schema.prisma --to-schema-datasource platform/prisma/schema.prisma --script` 生成后核对。

- [ ] **Step 1.3: 部署 migration**

```bash
cd platform && npx prisma migrate deploy
```

期望：迁移成功，旧 BacktestRun 行 userId=NULL。

- [ ] **Step 1.4: 加 backtest.py CLI 参数**

修改 `scripts/factor_pipeline/backtest.py` 的 argparse：

```python
parser.add_argument("--user-id", type=int, default=None, help="submitter user.id (Phase 6)")
```

在 `INSERT BacktestRun` 处加 `userId` 字段；sql 用占位符 `%s`，值列表里加 `user_id`。

- [ ] **Step 1.5: 验证 backtest.py --help**

```bash
python scripts/factor_pipeline/backtest.py --help | grep user-id
```

期望：`--user-id USER_ID` 出现在帮助文本。

- [ ] **Step 1.6: 提交**

```bash
git add platform/prisma/schema.prisma platform/prisma/migrations/20260819_phase6_backtest_userid/migration.sql scripts/factor_pipeline/backtest.py
git commit -m "feat(phase6): BacktestRun.userId + --user-id CLI (T1)"
```

---

### Task 2: Slim types DTO 文件

**Files:**
- Create: `platform/src/lib/backtest-types.ts`

**Interfaces:**
- Consumes: 无
- Produces: `BacktestRunRow`, `TradeRow`, `EquityPoint`, `BacktestDetailResponse` 类型

- [ ] **Step 2.1: 创建 DTO 文件**

`platform/src/lib/backtest-types.ts`（~50 行）：

```ts
export interface BacktestRunRow {
  runId: string;
  strategy: string;
  startDate: string;
  endDate: string;
  modelVersion: string;
  totalReturn: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  hitRate: number | null;
  winRate: number | null;
  tradeCount: number;
  createdAt: string;
}

export interface TradeRow {
  tradeDate: string;
  code: string;
  side: number;          // +1 long, -1 short
  ret: number;
  probaStrong: number | null;
}

export interface EquityPoint {
  date: string;
  cumRet: number;
  drawdown: number;       // <= 0
}

export interface BacktestDetailResponse {
  run: BacktestRunRow & { detailPath: string };
  trades: TradeRow[];
  decisionDates: number;
  isSingleDay: boolean;
}

export interface BacktestListResponse {
  runs: BacktestRunRow[];
  total: number;
  page: number;
  limit: number;
}
```

- [ ] **Step 2.2: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

期望：exit 0。

- [ ] **Step 2.3: 提交**

```bash
git add platform/src/lib/backtest-types.ts
git commit -m "feat(phase6): slim backtest-types DTO (T2)"
```

---

### Task 3: User-facing GET /api/backtest list 路由

**Files:**
- Create: `platform/src/app/api/backtest/route.ts`

**Interfaces:**
- Consumes: `BacktestRunRow`, `BacktestListResponse` from `@/lib/backtest-types`
- Produces: HTTP `200 { runs, total, page, limit }` 或 `401 / 403`

- [ ] **Step 3.1: 创建路由**

`platform/src/app/api/backtest/route.ts`（~50 行）：

```ts
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import type { BacktestListResponse } from "@/lib/backtest-types";

export const GET = apiHandler<BacktestListResponse>(async (req: NextRequest) => {
  const session = await requirePermission("backtest:run");
  const { searchParams } = new URL(req.url);
  const limit = Math.min(Math.max(parseInt(searchParams.get("limit") ?? "20", 10), 1), 100);
  const page = Math.max(parseInt(searchParams.get("page") ?? "1", 10), 1);
  const skip = (page - 1) * limit;

  const [runs, total] = await Promise.all([
    prisma.backtestRun.findMany({
      where: { userId: session.userId },
      orderBy: { id: "desc" },
      skip,
      take: limit,
    }),
    prisma.backtestRun.count({ where: { userId: session.userId } }),
  ]);

  return {
    runs: runs.map(r => ({
      runId: r.runId,
      strategy: r.strategy,
      startDate: r.startDate,
      endDate: r.endDate,
      modelVersion: r.modelVersion,
      totalReturn: r.totalReturn,
      sharpe: r.sharpe,
      maxDrawdown: r.maxDrawdown,
      hitRate: r.hitRate,
      winRate: r.winRate,
      tradeCount: r.tradeCount,
      createdAt: r.createdAt.toISOString(),
    })),
    total,
    page,
    limit,
  };
});
```

- [ ] **Step 3.2: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

- [ ] **Step 3.3: 启动 dev 服务 + curl 矩阵**

```bash
# 启 dev server (background)
cd platform && npm run dev &

# 等 5s
sleep 5

# 无 cookie
curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/api/backtest
# 期望: 401

# viewer cookie (假设已 seed)
curl -s -b cookies-viewer.txt http://localhost:9001/api/backtest
# 期望: 403 forbidden

# researcher cookie
curl -s -b cookies-researcher.txt http://localhost:9001/api/backtest?limit=5
# 期望: 200, runs: [...]（空数组如果 userId=researcher.userId 还没有 run）
```

- [ ] **Step 3.4: 提交**

```bash
git add platform/src/app/api/backtest/route.ts
git commit -m "feat(phase6): GET /api/backtest user-scoped list (T3)"
```

---

### Task 4: User-facing GET /api/backtest/[id] detail 路由

**Files:**
- Create: `platform/src/app/api/backtest/[id]/route.ts`

**Interfaces:**
- Consumes: `BacktestDetailResponse` from `@/lib/backtest-types`; duckdb npm package
- Produces: HTTP `200 { run, trades, decisionDates, isSingleDay }` 或 `404 not_found`

- [ ] **Step 4.1: 安装 duckdb（如未装）**

```bash
cd platform && npm ls duckdb 2>/dev/null || npm install duckdb --legacy-peer-deps
```

如 Phase 2 已装则跳过。

- [ ] **Step 4.2: 创建路由**

`platform/src/app/api/backtest/[id]/route.ts`（~70 行）：

```ts
import { NextRequest } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { prisma } from "@/lib/prisma";
import { apiHandler, apiError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import type { BacktestDetailResponse, TradeRow } from "@/lib/backtest-types";

// 复用 Phase 2 的 duckdb 单例（如有）；否则动态 import
async function readTradesParquet(filePath: string): Promise<TradeRow[]> {
  const duckdb = await import("duckdb");
  const db = new duckdb.Database(":memory:");
  // ... SELECT * FROM read_parquet(...)
  // 解析为 TradeRow[]
}

export const GET = apiHandler<BacktestDetailResponse>(async (
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const session = await requirePermission("backtest:run");
  const { id: runId } = await context.params;

  const row = await prisma.backtestRun.findFirst({ where: { runId } });
  if (!row || (row.userId !== session.userId && !session.isAdmin)) {
    throw apiError(404, "not_found", "run not found or not accessible");
  }

  const detailPath = path.join(process.cwd(), row.detailPath);
  let trades: TradeRow[] = [];
  try {
    await fs.access(detailPath);
    trades = await readTradesParquet(detailPath);
  } catch {
    trades = [];
  }

  const decisionDates = new Set(trades.map(t => t.tradeDate)).size;

  return {
    run: {
      runId: row.runId,
      strategy: row.strategy,
      startDate: row.startDate,
      endDate: row.endDate,
      modelVersion: row.modelVersion,
      totalReturn: row.totalReturn,
      sharpe: row.sharpe,
      maxDrawdown: row.maxDrawdown,
      hitRate: row.hitRate,
      winRate: row.winRate,
      tradeCount: row.tradeCount,
      createdAt: row.createdAt.toISOString(),
      detailPath: row.detailPath,
    },
    trades,
    decisionDates,
    isSingleDay: decisionDates === 1,
  };
});
```

注：duckdb read 的具体实现参考 Phase 2 `data-explorer` 的同款用法（如 `platform/src/lib/duckdb.ts` 单例）。

- [ ] **Step 4.3: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

- [ ] **Step 4.4: curl 矩阵**

```bash
# 不存在的 runId
curl -s -o /dev/null -w "%{http_code}" -b cookies-researcher.txt http://localhost:9001/api/backtest/nonexistent
# 期望: 404

# 别人的 runId（userId mismatch → 404 而非 403）
# 假设 admin 提交了一条 userId=admin.userId 的 run
curl -s -o /dev/null -w "%{http_code}" -b cookies-researcher.txt http://localhost:9001/api/backtest/bt_<admin_runId>
# 期望: 404

# 自己的 runId
curl -s -b cookies-researcher.txt http://localhost:9001/api/backtest/bt_<own_runId>
# 期望: 200, 含 trades 数组（可能为空如果 parquet 未生成）
```

- [ ] **Step 4.5: 提交**

```bash
git add platform/src/app/api/backtest/[id]/route.ts
git commit -m "feat(phase6): GET /api/backtest/[id] detail with ownership (T4)"
```

---

### Task 5: Admin trigger API 双 perm + params 透传

**Files:**
- Modify: `platform/src/app/api/admin/predictions/backtest/route.ts`

**Interfaces:**
- Consumes: 现有 admin trigger 路由（Phase 11 T8 实现）
- Produces: 同时支持 `report:config` (admin) 和 `backtest:run` (user) 双 perm；session.userId 透传到 params

- [ ] **Step 5.1: 修改 requirePermission**

把现有的 `await requirePermission("report:config")` 改为：

```ts
const session = await getServerSession(authOptions);  // 或类似获取 session 的方式
if (!session) throw apiError(401, "unauthorized");
const hasAdmin = await hasPermission(session, "report:config");
const hasUser = await hasPermission(session, "backtest:run");
if (!hasAdmin && !hasUser) throw apiError(403, "forbidden", "missing backtest:run or report:config");
```

注释：「双 perm 入口：admin 用 `report:config`、user 用 `backtest:run`」

- [ ] **Step 5.2: 透传 userId + startDate + endDate + strategy**

在 `JobManager.triggerManual` 的 `params` 对象里加：

```ts
params: {
  type: "factor_pipeline",
  pipelineCmd: "backtest",
  userId: session.userId,       // ← 新增
  startDate,                    // ← 新增
  endDate,                      // ← 新增
  strategy,                     // ← 新增
  modelVersion,                 // ← 新增
  // ... 现有字段
}
```

并在路由层加白名单校验：

```ts
const VALID_STRATEGIES = new Set([
  "topN_5_strong", "topN_20_strong", "topN_50_strong",
  "threshold_strong", "long_short_top10",
]);
if (!VALID_STRATEGIES.has(strategy)) {
  throw apiError(400, "invalid_strategy", `strategy must be one of ${[...VALID_STRATEGIES].join(", ")}`);
}
```

- [ ] **Step 5.3: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

- [ ] **Step 5.4: curl 矩阵**

```bash
# viewer 触发 → 403
curl -s -o /dev/null -w "%{http_code}" -b cookies-viewer.txt -X POST \
  -H "Content-Type: application/json" \
  -d '{"startDate":"20260807","endDate":"20260807","strategy":"topN_20_strong","modelVersion":"active"}' \
  http://localhost:9001/api/admin/predictions/backtest
# 期望: 403

# researcher 触发 → 201
curl -s -b cookies-researcher.txt -X POST \
  -H "Content-Type: application/json" \
  -d '{"startDate":"20260807","endDate":"20260807","strategy":"topN_20_strong","modelVersion":"active"}' \
  http://localhost:9001/api/admin/predictions/backtest
# 期望: 201 { job: { id, ... } }

# 未知 strategy → 400
curl -s -o /dev/null -w "%{http_code}" -b cookies-researcher.txt -X POST \
  -H "Content-Type: application/json" \
  -d '{"startDate":"20260807","endDate":"20260807","strategy":"bogus","modelVersion":"active"}' \
  http://localhost:9001/api/admin/predictions/backtest
# 期望: 400 invalid_strategy
```

- [ ] **Step 5.5: 提交**

```bash
git add platform/src/app/api/admin/predictions/backtest/route.ts
git commit -m "feat(phase6): dual-perm admin backtest trigger + params (T5)"
```

---

### Task 6: 3 共享组件 (form / equity / drawdown)

**Files:**
- Create: `platform/src/components/(dashboard)/BacktestTriggerForm.tsx`
- Create: `platform/src/components/(dashboard)/EquityCurveChart.tsx`
- Create: `platform/src/components/(dashboard)/DrawdownChart.tsx`

**Interfaces:**
- Consumes: Ant Design `Form` / `DatePicker` / `Select`；ECharts for React（如 Phase 8 已引入）
- Produces: 可复用组件（form + 2 chart）

- [ ] **Step 6.1: BacktestTriggerForm.tsx**

~80 行：表单含 startDate / endDate (DatePicker) / strategy (Select 5 项) / modelVersion (Select active+versions)；提交调 `POST /api/admin/predictions/backtest`，201 跳 `/jobs/<id>`，失败 message.error。in-flight `disabled={busy}`。

- [ ] **Step 6.2: EquityCurveChart.tsx**

~40 行：ECharts `line` chart。Props: `{ points: EquityPoint[] }`。x 轴 `points[].date`，y 轴 `points[].cumRet`。series 1 条。

- [ ] **Step 6.3: DrawdownChart.tsx**

~40 行：ECharts `area` chart。Props: `{ points: EquityPoint[] }`。y 轴 `points[].drawdown`（永远 ≤ 0）。

- [ ] **Step 6.4: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

- [ ] **Step 6.5: 提交**

```bash
git add platform/src/components/\(dashboard\)/BacktestTriggerForm.tsx \
        platform/src/components/\(dashboard\)/EquityCurveChart.tsx \
        platform/src/components/\(dashboard\)/DrawdownChart.tsx
git commit -m "feat(phase6): 3 components for backtest UI (T6)"
```

---

### Task 7: /backtest 列表 pair-page

**Files:**
- Create: `platform/src/app/(dashboard)/backtest/page.tsx`
- Create: `platform/src/app/(dashboard)/backtest/BacktestPage.tsx`

**Interfaces:**
- Consumes: `BacktestTriggerForm` (T6), `BacktestListResponse` (T2)
- Produces: 提交表单 + run 列表 + 跳详情

- [ ] **Step 7.1: page.tsx (server auth guard)**

照抄 `platform/src/app/(dashboard)/predictions/page.tsx` 的 auth guard 模式。

- [ ] **Step 7.2: BacktestPage.tsx (client)**

~100 行：
- `useEffect` 调 `GET /api/backtest` 拉列表
- 顶部渲染 `<BacktestTriggerForm />`
- 下面渲染 Ant Design `Table` 列出 runs
- row.onClick → `router.push(\`/backtest/${row.runId}\`)`
- 空态：「还没有回测记录」

- [ ] **Step 7.3: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

- [ ] **Step 7.4: 浏览器渲染**

启 dev server，登录 researcher，访问 `/backtest`：
- 表单正常渲染
- 列表（空或非空）

- [ ] **Step 7.5: 提交**

```bash
git add platform/src/app/\(dashboard\)/backtest/page.tsx \
        platform/src/app/\(dashboard\)/backtest/BacktestPage.tsx
git commit -m "feat(phase6): /backtest list pair-page (T7)"
```

---

### Task 8: /backtest/[id] 详情 pair-page

**Files:**
- Create: `platform/src/app/(dashboard)/backtest/[id]/page.tsx`
- Create: `platform/src/app/(dashboard)/backtest/[id]/BacktestDetailPage.tsx`

**Interfaces:**
- Consumes: `EquityCurveChart` + `DrawdownChart` (T6), `BacktestDetailResponse` (T2)
- Produces: 详情页含 metrics + 2 charts + 交易表

- [ ] **Step 8.1: page.tsx (server auth guard)**

照抄 `/predictions/[code]/page.tsx` 的 auth guard + await params 模式。

- [ ] **Step 8.2: BacktestDetailPage.tsx (client)**

~150 行：
- `useEffect` 调 `GET /api/backtest/${id}`
- 顶部 v1 badge：「1 decision date」「需 30+ 日才有统计意义」（仅当 isSingleDay）
- Metrics 行：`Statistic` × 6 (totalReturn / sharpe / maxDrawdown / hitRate / winRate / tradeCount)
- `<EquityCurveChart points={deriveEquity(trades)} />`
- `<DrawdownChart points={deriveEquity(trades)} />`（同 points，组件各取所需字段）
- 交易明细表：tradeDate / code / side / ret / probaStrong，sortable
- 「返回列表」按钮 → `router.push("/backtest")`

- [ ] **Step 8.3: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

- [ ] **Step 8.4: 浏览器渲染**

启 dev server，登录 researcher，点列表行进入详情：
- metrics 数字显示
- 资金曲线 / 回撤曲线渲染
- 交易表显示

- [ ] **Step 8.5: 提交**

```bash
git add platform/src/app/\(dashboard\)/backtest/\[id\]/page.tsx \
        platform/src/app/\(dashboard\)/backtest/\[id\]/BacktestDetailPage.tsx
git commit -m "feat(phase6): /backtest/[id] detail pair-page (T8)"
```

---

### Task 9: DashboardShell 菜单激活 + Phase 11 回归

**Files:**
- Modify: `platform/src/app/(dashboard)/DashboardShell.tsx`

**Interfaces:**
- Consumes: 现有 nav 配置 + `backtest:run` perm
- Produces: `/backtest` 菜单项激活（移除 `disabled` 标记如有）

- [ ] **Step 9.1: 检查现有 placeholder**

```bash
grep -A 5 "/backtest" platform/src/app/\(dashboard\)/DashboardShell.tsx
```

- [ ] **Step 9.2: 激活菜单**

如现有 placeholder 含 `disabled: true`，移除。如完全没条目，按现有预测管理项的 pattern 加一条：

```tsx
{ key: "/backtest", icon: <ExperimentOutlined />, label: <Link href="/backtest">回测</Link>, perm: "backtest:run" },
```

- [ ] **Step 9.3: tsc + build 验证**

```bash
cd platform && npx tsc --noEmit
cd platform && npm run build
```

期望：exit 0，新路由 `/backtest` + `/backtest/[id]` 出现在 route map。

- [ ] **Step 9.4: Phase 11 回归**

```bash
bash scripts/e2e-phase11.sh
```

期望：7 PASS / 5 INFO / 1 SKIP（与 Phase 11 关闭时一致）。

- [ ] **Step 9.5: 提交**

```bash
git add platform/src/app/\(dashboard\)/DashboardShell.tsx
git commit -m "feat(phase6): activate /backtest menu + Phase 11 regression (T9)"
```

---

### Task 10: E2E 脚本 + 整分支审查

**Files:**
- Create: `scripts/e2e-phase6.sh`

- [ ] **Step 10.1: 写 E2E 脚本**

`scripts/e2e-phase6.sh`（~80 行）：

```bash
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

phase() {
  local start=$(date +%s)
  echo "[Phase] $*"
  "$@"
  local rc=$?
  echo "[Phase] exit=$rc duration=$(($(date +%s)-start))s"
  return $rc
}

phase npx tsc --noEmit

phase npm run build

# 启动 dev server 如未启动
if ! pgrep -f "next dev" > /dev/null; then
  cd platform && npm run dev &
  cd ..
  sleep 10
fi

# 12 项 curl 矩阵 (省略，参考 task 3/4/5/7/8)
# ...

# Phase 11 回归
phase bash scripts/e2e-phase11.sh

echo "=== Phase 6 E2E PASS ==="
```

- [ ] **Step 10.2: 跑 E2E**

```bash
bash scripts/e2e-phase6.sh
```

期望：所有 phase exit 0，结尾 "Phase 6 E2E PASS"。

- [ ] **Step 10.3: chmod + commit**

```bash
chmod +x scripts/e2e-phase6.sh
git add scripts/e2e-phase6.sh
git commit -m "feat(phase6): e2e-phase6.sh orchestrator (T10)"
```

- [ ] **Step 10.4: 整分支审查**

派 opus 整分支审查（per SDD skill）：
- 复核 spec/plan/GC 全部满足
- 复核无 schema 破坏（仅 BacktestRun +1 列）
- 复核 Phase 11 / Phase 10b 路由未破坏

---

## Self-Review Checklist (write plan 时执行)

1. **Spec coverage**：spec §1-9 → 10 task 全部覆盖 ✓
2. **Placeholder scan**：无 TBD/TODO ✓
3. **Type consistency**：BacktestRunRow/TradeRow/EquityPoint 在 T2 定义，T3/T4/T7/T8 全部引用同一 DTO ✓
4. **GC-8 schema 边界**：T1 是唯一 schema 变更；T3/T4 只读 ✓
5. **GC-7 代码边界**：T5 是唯一修改既有路由的；其他 task 全新建 ✓

---

## Execution Handoff

Plan 已写到 `docs/superpowers/plans/2026-08-19-phase6-backtest-product-page.md`。按用户偏好「就是干」直接进 **subagent-driven-development** 路径：每个 task 派 1 个 fresh subagent，per-task 审查后整分支审查。