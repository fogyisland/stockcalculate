# Phase 6 — 回测引擎产品页面 设计规范

> **For agentic workers:** REQUIRED SUB-KILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Phase 11 T6 已有的 `scripts/factor_pipeline/backtest.py`（5 策略超短线回测引擎）包装成产品页面 `/backtest`：用户可提交一次单策略回测、浏览自己历史提交的 run 列表、查看单 run 的明细（交易表 + 资金曲线 + 回撤曲线）。

**Architecture:** Python 引擎 + Prisma `BacktestRun` 表（+1 列 userId）保持不变；Phase 6 新增 3 个 Node API 路由（user list / user detail / 透传 admin trigger）、2 个前端 pair-page（`/backtest` + `/backtest/[id]`）、3 个共享组件（trigger form / equity curve / drawdown）。前端日期用 Ant Design `DatePicker`、图表用 ECharts wrapper（沿用 Phase 8/11）。

**Tech Stack:** Next.js 15 (App Router) + Prisma 5 + Ant Design 5 + ECharts + apiHandler from Phase 10c + JobManager.triggerManual from Phase 10b + Python pymysql（写 BacktestRun.userId）。

**Spec:** 本文档为 Phase 6 设计规范。

---

## 背景

Phase 11 T6 已经实现 `scripts/factor_pipeline/backtest.py`（5 策略超短线回测引擎）+ `BacktestRun` Prisma 模型 + `triggerManual("report", {type:"factor_pipeline", pipelineCmd:"backtest"})` JobManager 触发路径 + `/api/admin/predictions/backtest` admin 触发端点。但用户面没有：

1. 没有 `/backtest` UI（菜单 placeholder 存在但页面是占位）
2. 没有 user-facing 列表/详情 API（admin 的 `/api/admin/predictions` 只给 admin 用）
3. 没有「按用户隔离」机制（任何有 `backtest:run` perm 的人都能触发，但提交者无痕迹）

Phase 6 补齐这 3 件。复用率约 75%。

---

## Global Constraints

- **GC-1 复用 Phase 11 T6 引擎**：`scripts/factor_pipeline/backtest.py` 不改业务逻辑（GC-8 沿用），仅加 1 个 CLI 参数 `--user-id` 透传到 `INSERT BacktestRun.userId`。
- **GC-2 仅触发 + 查看**：admin 仍走 `/admin/predictions/operations` 触发；user 走 `/backtest` 触发 + 列表 + 详情。不开放用户自定义策略参数（N/threshold 固定 5 选 1）。
- **GC-3 单策略/次**：每次提交只跑一个策略（5 选 1）。多策略批量、多 run 并排对比不在 v1 范围。
- **GC-4 详情 = 交易表 + 资金曲线 + 回撤曲线**：前端 trades 数组 derive 出 cumRet 与 drawdown，不让 Python 写新表。
- **GC-5 默认全量 + honest badge**：表单 start/end 默认填 `Prediction.tradeDate` 的 min/max；空数据时 "0 decision dates" 徽章，不静默绿。
- **GC-6 可见性 = 仅提交人可见**：`BacktestRun.userId` 列；admin 后台不受影响仍看全部。
- **GC-7 不动 Phase 10b/c/11 已完成代码**：error 中间件、cron、报告路由、predictions/admin/predictions/* 路由全部不改。`/api/admin/predictions/backtest` 端点放宽 perm 是 GC-7 的唯一例外（user 加 `backtest:run` 分支），且明确注释双 perm 入口。
- **GC-8 不修改任何 schema 已存在的表除 BacktestRun 外**：仅 `BacktestRun` 加 1 列 `userId Int?` + 1 索引。CollectionJob / User / Role / prediction / modelartifact / dailyfactor / factorcatalog 等不动。
- **GC-9 不引入新权限码**：复用 `backtest:run`（admin + researcher）和 `report:config`（admin only）。

---

## §1 整体架构

```
┌──────────────────────────────────────────────────────────────────────────┐
│                    用户浏览器                                                │
│                                                                          │
│   /backtest 列表页                  /backtest/[id] 详情页                │
│   ──────────────                   ────────────────                    │
│   [触发表单: 日期/策略/模型]            [Metrics + ECharts 资金曲线]        │
│   [我的 run 列表]                       [ECharts 回撤曲线]                 │
│   [点击行 → /backtest/[id]]            [交易明细表]                         │
└───────┬──────────────────────┬──────────────────────────────────────────┘
        │ POST                  │ GET
        ▼                       ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  Node API                                                                  │
│                                                                          │
│  /api/admin/predictions/backtest (POST, 放宽 perm)                       │
│     ├─ report:config  (admin) ─┐                                          │
│     └─ backtest:run   (user)  ─┴→ JobManager.triggerManual("report", {   │
│                                    type:"factor_pipeline",               │
│                                    pipelineCmd:"backtest",               │
│                                    userId, startDate, endDate,          │
│                                    strategy, modelVersion })            │
│  /api/backtest       (GET, backtest:run, filter by userId = self)        │
│  /api/backtest/[id]  (GET, backtest:run, ownership check → 404 if miss)   │
└───────┬──────────────────────────────────────────────────────────────────┘
        │ JobManager.triggerManual
        ▼
┌──────────────────────────────────────────────────────────────────────────┐
│  Python: scripts/factor_pipeline/backtest.py (+1 CLI arg --user-id)       │
│                                                                          │
│  read prediction WHERE tradeDate ∈ [startDate, endDate] AND modelVersion │
│  read parquet T+1 open / T close                                         │
│  run 5 strategies (picked one)                                            │
│  INSERT BacktestRun SET userId=?, ...                                    │
│  write parquet data/factors/backtest/{runId}/trades.parquet              │
└──────────────────────────────────────────────────────────────────────────┘
```

**复用率 75%**：
- 复用：Phase 11 T6 引擎（+1 CLI arg）、`BacktestRun` 模型（+1 列）、5 策略逻辑、JobManager `triggerManual` 触发路径、`/api/admin/predictions/backtest` admin 端点（放宽 + 加透传）、`/jobs` 进度查看页、Ant Design / ECharts 既有依赖
- 新增：1 schema 列 + migration、`backtest.py` +1 CLI arg、2 个 user-facing API 路由、1 个 admin 端点放宽 + 透传、2 个 pair-page、3 个共享组件、1 个 slim types 文件、1 个 E2E 脚本

---

## §2 数据模型变更

### 2.1 BacktestRun + userId（唯一 schema 变更）

```prisma
// platform/prisma/schema.prisma
model BacktestRun {
  // ... 现有字段 ...
  userId Int?  // Phase 6 新增：提交人 user.id（NULL = Phase 11 之前的 run/admin CLI 提交）
  @@index([userId])  // Phase 6 新增：按提交人过滤索引
}
```

Migration：`platform/prisma/migrations/20260819_phase6_backtest_userid/migration.sql`

```sql
ALTER TABLE BacktestRun ADD COLUMN userId INT NULL;
CREATE INDEX BacktestRun_userId_idx ON BackTestRun (userId);  -- 注意大小写
```

**兼容性**：旧 BacktestRun 行 userId=NULL；user API 过滤 `WHERE userId = :self` 自动隐式排除；admin API 不加过滤仍看全部。

---

## §3 API 设计

### 3.1 `GET /api/backtest` — 列出自己提交的 run（user-facing）

**Auth:** `requirePermission("backtest:run")`

**Query:**
- `limit` (default 20, max 100)
- `page` (default 1)

**Response 200:**
```json
{
  "runs": [
    {
      "runId": "bt_20260819143022_a1b2c3_topN_20_strong",
      "strategy": "topN_20_strong",
      "startDate": "20260807",
      "endDate": "20260807",
      "modelVersion": "v20260815160203",
      "totalReturn": -0.0248,
      "sharpe": null,
      "maxDrawdown": null,
      "hitRate": null,
      "winRate": null,
      "tradeCount": 20,
      "createdAt": "2026-08-19T14:30:22.000Z"
    }
  ],
  "total": 15,
  "page": 1,
  "limit": 20
}
```

**Logic:**
1. session = current user
2. prisma.backtestRun.findMany({ where: { userId: session.userId }, orderBy: { id: 'desc' }, skip, take })
3. return runs

### 3.2 `GET /api/backtest/[id]` — 单 run 详情（user-facing）

**Auth:** `requirePermission("backtest:run")` + ownership check

**Response 200:**
```json
{
  "run": {
    "runId": "bt_...",
    "strategy": "topN_20_strong",
    "startDate": "20260807",
    "endDate": "20260807",
    "modelVersion": "v20260815160203",
    "totalReturn": -0.0248,
    "sharpe": null,
    "maxDrawdown": null,
    "hitRate": null,
    "winRate": null,
    "tradeCount": 20,
    "detailPath": "data/factors/backtest/bt_.../trades.parquet",
    "createdAt": "..."
  },
  "trades": [
    { "tradeDate": "20260807", "code": "002900", "side": 1, "ret": 0.031, "probaStrong": 0.92 }
  ],
  "decisionDates": 1,
  "isSingleDay": true
}
```

**Logic:**
1. prisma findFirst({ where: { runId } })
2. if !found → 404 not_found
3. if userId !== session.userId && !session.isAdmin → **404 not_found**（不返 403，避免存在性泄漏）
4. read parquet via duckdb or pyarrow → return trades array
5. decisionDates = count(distinct tradeDate) in trades
6. isSingleDay = decisionDates === 1

**Parquet read in Node:** use `duckdb` npm package（与 Phase 2 复用）。如 parquet 文件缺失 → trades: []，前端展示 "交易明细缺失" 空态（不 500）。

### 3.3 `POST /api/admin/predictions/backtest` — 触发（双 perm 入口，放宽）

**Auth:** `requirePermission("report:config")` **OR** `requirePermission("backtest:run")`

**Body:**
```json
{
  "startDate": "20260807",      // YYYYMMDD
  "endDate": "20260807",
  "strategy": "topN_20_strong",  // 5 选 1 白名单
  "modelVersion": "active"       // "active" | 具体 version 字符串
}
```

**Logic:**
1. requirePermission EITHER `report:config` OR `backtest:run`（双 perm 入口，注释清楚）
2. validate strategy ∈ {topN_5_strong, topN_20_strong, topN_50_strong, threshold_strong, long_short_top10}
3. validate endDate - startDate <= 365 days
4. normalize dates with `normalizeTradeDate` from T8-fix
5. if modelVersion === "active": query ModelArtifact.findFirst({ where: { isActive: true } }) → if null, return 503 no_active_model
6. jobParams = {
     type: "factor_pipeline",
     pipelineCmd: "backtest",
     userId: session.userId,          // ← 新增
     startDate, endDate, strategy, modelVersion: resolved
   }
7. JobManager.triggerManual("report", jobParams) → 201 { job: { id, ... } }

**改 diff 大小**：约 +15/-3 行于现有 `/api/admin/predictions/backtest/route.ts`。

---

## §4 前端设计

### 4.1 `/backtest` 列表页（pair-page pattern）

**Server `page.tsx`：** auth guard（已有模式，照抄 `/predictions/page.tsx`）

**Client `BacktestPage.tsx`：**

布局：

```
┌─────────────────────────────────────────────────────┐
│ 提交新回测                                          │
│ ┌─────────┬─────────┬──────────┬────────┬────────┐ │
│ │ 开始日期 │ 结束日期 │ 策略     │ 模型   │ 提交  │ │
│ └─────────┴─────────┴──────────┴────────┴────────┘ │
│ 提示：v1 仅 1 个决策日 (20260807)，需 30+ 日才有统计意义 │
├─────────────────────────────────────────────────────┤
│ 我的回测 (15)                                       │
│ ┌─────────────────────────────────────────────────┐ │
│ │ runId | 策略 | 区间 | totalReturn | createdAt  │ │
│ │ ...   | ...  | ... | ...        | ...         │ │
│ └─────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────┘
```

**触发流程（`BacktestTriggerForm.tsx`）：**
1. 默认值：useEffect 调 `GET /api/predictions?limit=1` 拿 tradeDate 范围填默认值（最广）
2. 提交：`POST /api/admin/predictions/backtest` → 201 { job.id } → `router.push(/jobs/<job.id>)`（沿用 Phase 10b / 11 决策）
3. 失败：message.error(`提交失败: ${msg}`)
4. in-flight：`disabled={busy}`

**列表（自渲染表格，不抽组件）：**
- columns: runId（短 hash）/ 策略 / 区间 / totalReturn / winRate / createdAt
- rowKey: runId
- onRow.onClick → `router.push(/backtest/${runId})`
- 分页：limit=20, page=1
- 空态：「还没有回测记录」

### 4.2 `/backtest/[id]` 详情页（pair-page pattern）

**Server `page.tsx`：** auth guard

**Client `BacktestDetailPage.tsx`：**

布局：

```
┌─────────────────────────────────────────────────────┐
│ Run: bt_20260819...   [返回列表]                     │
├─────────────────────────────────────────────────────┤
│ Metrics:                                            │
│   totalReturn | sharpe | maxDrawdown | hitRate | winRate | trades │
│   -2.48%      | -      | -           | -        | -       | 20    │
├─────────────────────────────────────────────────────┤
│ 资金曲线 (ECharts line)                              │
│ ┌─────────────────────────────────────────────────┐ │
│ │ ╱╲╱─╲╱                                        │ │
│ └─────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────┤
│ 回撤曲线 (ECharts area)                              │
│ ┌─────────────────────────────────────────────────┐ │
│ │ ▼▽▽                                            │ │
│ └─────────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────────┤
│ 交易明细                                            │
│ ┌─────────────────────────────────────────────────┐ │
│ │ tradeDate | code | side | ret | probaStrong    │ │
│ └─────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────┘
```

**Metrics 行：** `Statistic` × 6（沿用 Phase 11 admin predictions 页）

**`EquityCurveChart.tsx`：** ECharts `line` chart，x 轴 `cumRet.date`，y 轴 `cumRet.value`，series 1 条

**`DrawdownChart.tsx`：** ECharts `area` chart，同 x 轴，y 轴是 running max - current 的负值（永远 ≤ 0）

**交易明细表：** Ant Design `Table`，列 = tradeDate / code / side / ret / probaStrong，sortable

**v1 badge：** 「1 decision date」「需 30+ 日才有统计意义」徽章置顶

### 4.3 菜单激活

`platform/src/app/(dashboard)/DashboardShell.tsx` 现有 placeholder：

```tsx
{ key: "/backtest", icon: ..., label: <Link href="/backtest">回测</Link>, perm: "backtest:run" }
```

Phase 6 把 placeholder 替换为真实链接 + 修 `disabled: true`（如存在）。

---

## §5 Python 引擎改动

### 5.1 backtest.py 新增 CLI arg

```python
# argparse add_argument("--user-id", type=int, default=None)
```

### 5.2 INSERT BacktestRun 增加 userId 字段

```python
executemany(
    "INSERT INTO BacktestRun (runId, strategy, startDate, endDate, modelVersion, "
    "totalReturn, sharpe, maxDrawdown, hitRate, winRate, tradeCount, detailPath, "
    "createdAt, userId) VALUES (...)",
    [(..., user_id)],
)
```

---

## §6 E2E 验收（12 项）

1. `cd platform && npx tsc --noEmit` exit 0
2. `cd platform && npm run build` exit 0（含新路由编译）
3. `curl GET /api/backtest` 无 cookie → 401
4. `curl GET /api/backtest` viewer cookie → 403（viewer 无 `backtest:run`）
5. `curl GET /api/backtest` researcher cookie → 200 + 自己 run 列表
6. `curl GET /api/backtest/[id]` researcher A + id 属于 researcher B → 404
7. `curl POST /api/admin/predictions/backtest` body 含 startDate/endDate/strategy 带 researcher cookie → 201 + jobId
8. 7 提交后 ~5 分钟查 `/api/backtest` → 新 runId 行出现，userId = researcher.userId
9. `curl GET /api/backtest/[id]` 同 researcher cookie → 200 + trades 非空 + metrics 非 null
10. `/backtest` 页面浏览器渲染：表单 + 列表 + 详情页都正常
11. 无 cookie 直访 `/backtest` → 307 重定向 `/login`
12. Phase 10b + Phase 11 路由未被破坏（回归验证：跑 `scripts/e2e-phase11.sh` 仍 7 PASS / 5 INFO / 1 SKIP）

E2E 脚本：`scripts/e2e-phase6.sh`（tsc + build + curl 矩阵 + Phase 11 回归）

---

## §7 不在 v1 范围

- 多策略批量提交
- 多 run 并排对比
- 用户自定义 N / threshold
- 用户配置 cron 定时回测（Phase 11 T7 已实现系统级 cron）
- 实时曲线（用户每次开详情页现 derive）
- Admin 后台专门 `/admin/backtest` 页面（admin 用现有 `/admin/predictions` 即可）

---

## §8 风险与缓解

| 风险 | 严重度 | 缓解 |
|---|---|---|
| `BacktestRun` schema 变更阻塞其他读 BacktestRun 代码 | 低 | 只有 Phase 6 路由 + 现有 `/api/admin/predictions` 两处读；userId 可 NULL，旧数据 NULL 即可被 admin 看到，user 看不到（隐式过滤） |
| `featureImportance` JSON 解析失败导致 ECharts 报错 | 低 | 详情页 metrics 不读 featureImportance；只读 BacktestRun 表字段 |
| ECharts bundle size 影响 | 中 | T1 检查 Phase 8 是否已引入 ECharts；如未引入则同步引入 |
| 复用 admin 路由双 perm 入口让职责模糊 | 中 | 路由顶部明确注释「双 perm：admin 用 `report:config`、user 用 `backtest:run`」；userId 透传逻辑集中一个函数 |
| `factor-jobs.ts` 的 GC-11 限制 | 低 | Phase 6 触发路径与 Phase 11 `pipelineCmd="backtest"` 同形，复用 T7 已建好的 `report` taskName + `params.type="factor_pipeline"` 鉴别器，无新 GC-11 编辑 |
| parquet 路径被未授权用户通过详情页触发路径枚举 | 低 | `/api/backtest/[id]` 已经在路由层校验 ownership；不暴露 file 路径，只返回解析后的 JSON 数组 |
| BacktestRun 已存在但 parquet 被手动删除 | 低 | 详情页 trades: [] + 「交易明细缺失」空态，不 500 |

---

## §9 文件落点

```
platform/prisma/
  schema.prisma                                  # BacktestRun +1 列 +1 index
  migrations/20260819_phase6_backtest_userid/migration.sql

scripts/factor_pipeline/
  backtest.py                                    # +1 arg + INSERT 含 userId

platform/src/lib/
  backtest-types.ts                              # 新建 slim DTOs

platform/src/app/api/backtest/
  route.ts                                       # 新建 GET list
  [id]/route.ts                                  # 新建 GET detail

platform/src/app/api/admin/predictions/backtest/
  route.ts                                       # 改：放宽 perm + 透传 params

platform/src/app/(dashboard)/backtest/
  page.tsx                                       # 新建 server auth guard
  BacktestPage.tsx                               # 新建 client list+form
  [id]/page.tsx                                  # 新建 server auth guard
  [id]/BacktestDetailPage.tsx                    # 新建 client detail

platform/src/components/(dashboard)/
  BacktestTriggerForm.tsx                        # 新建
  EquityCurveChart.tsx                           # 新建 ECharts line
  DrawdownChart.tsx                              # 新建 ECharts area

platform/src/app/(dashboard)/DashboardShell.tsx # 改：激活 /backtest 菜单

scripts/
  e2e-phase6.sh                                  # 新建 E2E
```