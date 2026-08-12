# Phase 10b — 报告导出 (Scheduled Reports) 设计规格

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 admin 配置定时生成 4 类研究报告 (个股深度 PDF / 选股结果 CSV+Excel / 自选股快照 CSV / 市场摘要 PDF), 所有登录用户可浏览和下载生成的报告.

**Architecture:** 复用现有 `JobManager` (`platform/src/lib/job-manager.ts`) — Node 端调度与日志, Python 端报告渲染 (reportlab + matplotlib + pandas + openpyxl + pyarrow + pymysql). 新增 `taskName="report"` 注册到 `buildCommand()`, Python 脚本 `scripts/generate_report.py` 按 `params.type` switch 渲染并写 `data/reports/<YYYY-MM>/<jobId>.<ext>`. 新增 `params Json?` + `artifactPath String?` + `artifactSize Int?` + `artifactMime String?` 列到 `CollectionJob`. 新增 2 个权限码 (`report:config` admin-only, `report:view` 所有登录用户). 新增 2 个页面 (`/reports` 浏览 + `/admin/reports` 配置) 与 9 个 API 路由 (admin 6 + 用户 3).

**Tech Stack:**
- 前端: Next.js 15 App Router + React 19 + antd 5 + @ant-design/icons (已有)
- 后端: Next.js Route Handlers + Prisma 5 (已有)
- 报告渲染: Python 3.x + reportlab + matplotlib + pandas + openpyxl + pyarrow + pymysql (新引入)
- 调度: 现有 30s polling scheduler + cron-parser (已有, 直接复用)
- 鉴权: 现有 `requirePermission(code)` + `prisma.userRole` (已有)

## Global Constraints

1. **路径全部位于** `platform/src/app/**`、`platform/prisma/**`、`scripts/**`, 不创建顶层目录.
2. **不改任何 Prisma 既有 schema 字段语义**; 仅给 `CollectionJob` 加 4 列 (`params Json?`、`artifactPath String?`、`artifactSize Int?`、`artifactMime String?`).
3. **不新增 npm 依赖**; Python 仅新增 6 个标准库外的包 (reportlab, matplotlib, pandas, openpyxl, pyarrow, pymysql), 用 `pip install -r scripts/requirements.txt` 或 venv 管理.
4. **复用现有 JobManager**: `triggerManual` / `scheduleCron` / 30s polling tick 不动; 仅注册 `"report"` 到 `TaskName` union + `logDirFor()` + `buildCommand()`.
5. **错误模式与 Phase 10a 一致**: 业务保护错误结构化 400 (`{error}`); `requirePermission` 抛 → 500 (Phase 8 carryover, Phase 10c 修).
6. **权限码语义**: `report:config` 仅 admin 角色持有 (CRUD 调度 + 立即触发); `report:export` (既有 seed 已有, 含义改为"浏览与下载报告") 给 admin + researcher + viewer 三角色持有. 复用 `report:export` 而不是新建 `report:view`, 避免权限码爆炸; `/reports` 菜单项在 DashboardShell.tsx 已用 `perm: "report:export"`.
7. **报告永久保留**: admin 手动删除; **不**实现 retention 任务. 保留策略日后可加.
8. **不引入新的运行时进程**: Python 报告脚本仍走 `child_process.spawn` 单进程模型 (与现有 4 个任务一致).
9. **artifact 路径格式**: `data/reports/<YYYY-MM>/<jobId>.<ext>`, 按月分目录; `<YYYY-MM>` 用 UTC; `<ext>` 是 `pdf|csv|xlsx`; `<jobId>` 是 Prisma auto-increment id.
10. **artifactMime 必须是标准 MIME**: `application/pdf` / `text/csv; charset=utf-8` / `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
11. **下载响应**: `Content-Disposition: attachment; filename="<jobId>.<ext>"` (用 ASCII 文件名避免 RFC 5987 编码兼容问题); 文件不存在返回 404 `{error: "artifact missing"}`.
12. **params 验证**: admin POST/PATCH `/api/admin/reports` 时, 用一个集中的 `validateReportParams(type, params)` 函数, 失败返回结构化 400 `{"error": "invalid params", "field": "..."}`. **不**用 zod (避免新增 npm 依赖); 手写 TypeScript guard.
13. **type 字段白名单**: `"stock_research" | "screener_result" | "watchlist_snapshot" | "market_summary"`. 任何其他值 → 400 `unknown report type`.
14. **stock_research 的 codes 限制**: 1–10 个, 每个必须是 6 位数字 (A 股代码格式). 超过或为非数字 → 400.
15. **screener_result 的 query 字段**: 与 `/api/screener/run` 的入参 schema 严格一致 (本阶段从 `src/lib/screener.ts` 或 `/api/screener/run` route 复制类型). v1 简化: admin 表单直接粘贴完整 JSON, UI 校验 JSON.parse 不抛.
16. **watchlist_snapshot 的 ownerUserId**: 留空 = "所有用户的活跃自选股快照"; 非空 = 指定用户的活跃自选股快照 (按 `UserWatchlist.isActive=true` 过滤). 必须存在该 userId → 否则 400 `owner not found`.
17. **market_summary 的 date**: 留空 = 报告生成时的"昨日" (按 Asia/Shanghai 时区算交易日); 非空 = 必须是 `YYYY-MM-DD` 格式且 ≤ 昨日, 否则 400. 找不到对应交易日的 K 线 → 报告生成失败, error="no trading data on <date>".
18. **cron 验证**: 用 `cron-parser` 的 `parseExpression(cron).next()` 必须不抛; cron 字符串长度 ≤ 100.
19. **列表分页**: `/api/reports` 与 `/api/admin/reports` 默认 `limit=20`, 上限 `100`. 按 `createdAt DESC` 排序.
20. **CSV 编码**: 写文件时 UTF-8 with BOM (`﻿` 前缀), Excel 中文不乱码.
21. **PDF 字体**: reportlab 注册一个支持中文的 TTF 字体 (思源黑体/Noto Sans CJK SC), 用 `reportlab.pdfbase.ttfonts.TTFont` 注册为 `BodyFont`/`TitleFont`, 所有 Paragraph/Table 文本走该字体. TTF 文件路径走 `scripts/fonts/NotoSansSC-Regular.otf` (OpenType, 也可), 缺失字体时 Python 进程 fail-fast, error 写到 `CollectionJob.error`.
22. **Python 报告脚本 stdout 协议**: 渲染成功后, Python 必须最后打印一行 `ARTIFACT_PATH=<absolute path>`, Node 端用正则末行解析并 `update artifactPath`. 其他 stdout 走现有 logTail 机制. 渲染失败 → exit 非 0 + stderr 进 error 字段.
23. **Python 报告脚本入参**: `--params '<json-string>'` (一个 CLI arg). Node 端 `buildCommand("report", params)` 把 JSON.stringify 后的字符串注入, 并用单引号包裹 (假设 params 内无单引号 — 加 JSON 转义兜底).
24. **生成时长上限**: 单次生成 5 分钟内未结束视为失败 (现有 stale-recovery 30 分钟覆盖). 不需要新加超时.
25. **预览**: v1 不做"未保存前预览 PDF". admin 提交后等下一次 cron tick 或点"立即跑".
26. **审计**: v1 不记录"谁在何时下载了哪个报告" (留待后续).
27. **消息文案**: 全部中文, 与 Phase 10a 中文一致.
28. **tsc 严格**: 所有新代码 `npx tsc --noEmit` exit 0; Python 脚本类型注解完整, mypy 暂不强制 (后续可加).

---

## §1 架构总览

### 1.1 数据流

```
[Admin 在 /admin/reports 配置调度]
        │
        ▼ POST /api/admin/reports
[Node: 写 CollectionJob(status=pending, taskName=report, trigger=scheduled, cron=...)]
        │
        ▼ (30s 后, 现有 scheduler tick 命中)
[Node: triggerManual → enqueue 到 JobManager.pendingQueue]
        │
        ▼ buildCommand("report", params)
[Node: child_process.spawn("python", ["scripts/generate_report.py", "--params", jsonString])]
        │
        ▼ Python 启动, stdout 流式输出日志
[Python: 按 params.type switch → 加载数据 → 渲染 → 写 data/reports/<YYYY-MM>/<jobId>.<ext>]
        │
        ▼ Python exit 0 + 末行 ARTIFACT_PATH=...
[Node: parse 末行 → update CollectionJob(artifactPath, artifactSize, artifactMime, status=succeeded)]
        │
        ▼ (或: Python exit 非 0)
[Node: update CollectionJob(status=failed, error=stderr last 4KB)]

[User 在 /reports 浏览]
        │
        ▼ GET /api/reports
[Node: 查 CollectionJob WHERE status=succeeded AND taskName=report → ReportSummary[]]
        │
        ▼ 点下载
[Node: stream artifactPath → Content-Disposition: attachment]
```

### 1.2 复用清单

| 现有组件                                    | 复用方式                                              |
|---------------------------------------------|-------------------------------------------------------|
| `CollectionJob` / `CollectionLog` Prisma 模型 | 加 4 列 (params/artifactPath/artifactSize/artifactMime), 不动其他 |
| `JobManager` (`src/lib/job-manager.ts`)      | 注册 `"report"` 到 `TaskName` + `logDirFor` + `buildCommand` |
| `tickScheduler()` 30s polling                | 直接复用, 不动                                       |
| `triggerManual()`                             | 直接复用                                              |
| `requirePermission(code)`                    | 新增 2 个 code: `report:config` / `report:view`       |
| `cron-parser`                                | 直接复用                                              |
| DashboardShell `MENU_ITEMS`                  | 加 2 项 (perm 过滤自动生效)                          |
| 现有 antd 风格 + 菜单/列表/Modal 模式         | 直接复用                                              |
| MySQL 5.7 (Admin909217) + Prisma 5            | 既有, 仅需新 migration 加列                          |

### 1.3 新增清单

| 新增                                                | 类型     | 行数估计 |
|-----------------------------------------------------|----------|----------|
| `platform/prisma/migrations/<ts>_job_artifact/migration.sql` | Migration | ~10      |
| `platform/src/lib/report-types.ts`                  | TS       | ~80      |
| `platform/src/lib/report-params.ts`                 | TS       | ~120     |
| `platform/src/app/api/admin/reports/route.ts`       | Route    | ~80      |
| `platform/src/app/api/admin/reports/[id]/route.ts`  | Route    | ~70      |
| `platform/src/app/api/admin/reports/[id]/run/route.ts` | Route   | ~25      |
| `platform/src/app/api/reports/route.ts`             | Route    | ~40      |
| `platform/src/app/api/reports/[id]/route.ts`        | Route    | ~25      |
| `platform/src/app/api/reports/[id]/download/route.ts` | Route   | ~35      |
| `platform/src/app/(dashboard)/admin/reports/page.tsx` | Page   | ~15      |
| `platform/src/app/(dashboard)/admin/reports/SchedulesPage.tsx` | Client | ~180  |
| `platform/src/app/(dashboard)/admin/reports/ScheduleFormModal.tsx` | Client | ~220 |
| `platform/src/app/(dashboard)/reports/page.tsx`     | Page     | ~15      |
| `platform/src/app/(dashboard)/reports/ReportsBrowsePage.tsx` | Client | ~120 |
| `scripts/generate_report.py`                         | Python   | ~350     |
| `scripts/requirements.txt`                           | TXT      | ~5       |
| `scripts/fonts/NotoSansSC-Regular.otf`               | 字体文件 | 二进制   |
| 修改 `platform/src/lib/job-manager.ts`              | TS       | +10      |
| 修改 `platform/prisma/schema.prisma`                | Prisma   | +4 列    |
| 修改 `platform/prisma/seed.ts` (或新 migration)     | TS       | +2 权限  |
| 修改 `platform/src/app/(dashboard)/DashboardShell.tsx` | TS    | +2 菜单项 |
| 修改 `platform/src/types/auth.ts`                    | 不需要  | —        |

---

## §2 Schema 与数据模型

### 2.1 Prisma 迁移

文件: `platform/prisma/migrations/<timestamp>_job_artifact_columns/migration.sql`

```sql
ALTER TABLE CollectionJob
  ADD COLUMN params        JSON     NULL,
  ADD COLUMN artifactPath  VARCHAR(512) NULL,
  ADD COLUMN artifactSize  INT      NULL,
  ADD COLUMN artifactMime  VARCHAR(128) NULL;

CREATE INDEX CollectionJob_taskName_status_createdAt_idx
  ON CollectionJob (taskName, status, createdAt DESC);
```

`schema.prisma` 对应加:

```prisma
model CollectionJob {
  // ... 既有字段不动

  params        Json?
  artifactPath  String?  @db.VarChar(512)
  artifactSize  Int?
  artifactMime  String?  @db.VarChar(128)

  @@index([taskName, status, createdAt(sort: Desc)])
  // 既有其他 @@index 不动
}
```

### 2.2 taskName 注册

文件: `platform/src/lib/job-manager.ts` (修改, +约 10 行)

```ts
export type TaskName = "stock_list" | "daily" | "minute" | "adjust_factors" | "report";

function logDirFor(taskName: TaskName): string {
  // 既有 4 项 switch + 新增:
  if (taskName === "report") return path.join(REPO_ROOT, "data/reports");
  // ...
}

function buildCommand(taskName: TaskName, params?: unknown): { cmd: string; args: string[] } {
  // 既有 4 项 + 新增:
  if (taskName === "report") {
    const json = JSON.stringify(params ?? {});
    return {
      cmd: "python",
      args: [path.join(REPO_ROOT, "scripts/generate_report.py"),
             "--job-id", String(/* jobId 需要传进来, 见下 */),
             "--params", json],
    };
  }
  // ...
}
```

**修订:** `buildCommand` 当前签名是 `(taskName: TaskName, params?: unknown)`. 调用方 (`triggerManual`) 需要把 `jobId` 也透传进 Python (用于写 `data/reports/<YYYY-MM>/<jobId>.<ext>`). 因此扩展 `buildCommand` 签名为 `(taskName: TaskName, ctx: { jobId: number; params?: unknown })`, 既有 4 个 taskName 的分支不受影响 (只需让 `ctx` 在其分支内可忽略), 新增的 `"report"` 分支读取 `ctx.jobId` 与 `ctx.params`.

### 2.3 权限码 seed

文件: 修改 `platform/prisma/seed.ts` (~15 行改动). 既有 seed 已含 `report:export` (admin + researcher 持有, viewer 没有), 本阶段:

1. 把 `report:export` 的语义从"导出报告 (占位)" 改为"浏览与下载报告"; `name` 从 `"导出报告"` 改为 `"浏览与下载报告"`.
2. 把 `report:export` 加到 viewer 角色 (修改 `ROLE_PERMS.viewer` 数组).
3. 新增 `report:config` 权限码, 仅 admin 持有.

实际改动:

```ts
// PERMISSIONS 数组里修改现有项 + 新增 1 项
{ code: "report:export", name: "浏览与下载报告" },  // 改 name
{ code: "report:config", name: "配置报告调度" },    // 新增

// ROLE_PERMS 改 viewer 数组
viewer: ["data:read", "realtime:read", "report:export"],   // 追加 report:export

// admin 已经拿到 PERMISSIONS.map(p => p.code) 所以自动拿到 report:config; researcher 已拿到 report:export, 不动
```

注: 既有的 `userRole.deleteMany + createMany` 模式 (line 48-51) 会因 PERMISSIONS 数组变更自动重建 rolePermission 关联, 不需要手写新 upsert.

### 2.4 4 种 report params schema

#### 2.4.1 stock_research (个股深度 PDF)

```ts
interface StockResearchParams {
  type: "stock_research";
  codes: string[];   // 1–10 个, 6 位数字
}
```

**输出:** 单个 PDF, 内容为每只股票一个 section:
- 标题: `<code> <displayName>` (例 "000001 平安银行")
- K 线图 (近 250 个交易日日线, 含 MA5/MA10/MA20 叠加, matplotlib 渲染)
- 关键指标表: 最新价、52 周高低、当日成交额、当日涨跌幅
- 调整后价格最近 30 日对比 (前复权 vs 不复权, 双线图, 若该股票有 adjust_factors parquet)
- 文本摘要: 行业、上市日期、所属市场 (从 `stock_list.parquet` 读)

> 本阶段**不**接入 PE/PB/市值等基本面数据 (parquet 数据集无此字段). 仅展示 K 线 + 价格指标 + 股票元信息 + 调整后价格. 未来基本面数据接入后再扩展此 section.

#### 2.4.2 screener_result (选股结果 CSV + XLSX)

```ts
interface ScreenerResultParams {
  type: "screener_result";
  query: object;   // 与 POST /api/screener/run 入参 schema 一致
}
```

**输出:** 两个文件, 同一 jobId 同目录下:
- `<jobId>.csv` — UTF-8 BOM, 列同 `/api/screener/run` 返回的每只股票字段
- `<jobId>.xlsx` — openpyxl, 同字段, 加表头加粗 + 列宽自适应

**artifact 写入顺序:** 先 csv 后 xlsx; artifactPath 字段记录 csv 路径 (xlsx 路径记录在 stdout 末尾多打一行 `ARTIFACT_XLSX_PATH=...`, Node 端可选择性记录到 logTail, **不**入库). 下载时按 `Accept` header 返回 csv 还是 xlsx (见 §3 API). 若只想要 csv, admin 在下载按钮加 ?format=csv 显式.

> 简化: v1 artifactPath 只存 csv 路径, xlsx 视为附加产出. Download 路由读 `Accept` 决定流哪个文件; 若 Accept 含 `spreadsheetml.sheet` 且 xlsx 文件存在 → 流 xlsx, 否则 → 流 csv.

#### 2.4.3 watchlist_snapshot (自选股快照 CSV)

```ts
interface WatchlistSnapshotParams {
  type: "watchlist_snapshot";
  ownerUserId?: string;  // 留空表示 "所有用户"
}
```

**输出:** 单个 CSV, 列:
- `userId`, `username`, `stockCode`, `stockName` (来自 stock_list.parquet join), `addedAt`
- 按 `userId ASC, stockCode ASC` 排序

**ownerUserId 留空语义:** 跨用户聚合所有 `UserWatchlist` 行 (注意: UserWatchlist 模型无 `isActive` 字段, 只有 userId+code+createdAt; 软删除语义本期不引入). **不**含任何价格/行情快照 (本期无报价数据接入; 后续接 Phase 8 realtime snapshot 后可扩展).

#### 2.4.4 market_summary (市场摘要 PDF)

```ts
interface MarketSummaryParams {
  type: "market_summary";
  date?: string;  // 留空 = 生成时的"昨日" (Asia/Shanghai); 格式 YYYY-MM-DD
}
```

**输出:** 单个 PDF, 内容:
- 标题: "A 股市场摘要 · <date>"
- 关键统计: 当日总成交额(亿元)、上涨/下跌/平盘家数 (从全市场 daily parquet 聚合)
- 涨幅榜 Top 10 (按 `pctChange` 降序)
- 跌幅榜 Top 10 (按 `pctChange` 升序)
- 成交额 Top 10 (按 `amount` 降序)
- 行业涨跌幅均值 Top 5 / Bottom 5 (按 `stock_list.parquet` 的 industry 聚合)

**昨日计算:** Asia/Shanghai 时区今日 0 点后退一天. 若昨日是非交易日 (周末/节假日 — 用内置静态中国节假日列表 v1 简化: 只判周六周日, 节假日后续可加), 向前找到最近一个交易日 (连续向前 while 是周末).

---

## §3 API 表面

### 3.1 Admin 路由 (全部 `requirePermission("report:config")`)

#### POST `/api/admin/reports`

新建调度. 入参:
```ts
{
  type: "stock_research" | "screener_result" | "watchlist_snapshot" | "market_summary";
  cron: string;                 // 长度 ≤ 100
  params: object;               // 走 validateReportParams(type, params)
}
```

行为:
1. 验证 `type` 白名单 + `cron` 可解析 (cron-parser 不抛) + `params` 走 §2.4 对应 schema
2. `prisma.collectionJob.create({ data: { taskName: "report", trigger: "scheduled", status: "pending", cron, params, scheduledAt: nextCronDate(cron) } })`
3. 返回 `201 { job: CollectionJob }` (序列化 JSON)

错误:
- `400 { error: "unknown report type" }`
- `400 { error: "invalid cron expression" }`
- `400 { error: "invalid params", field: "..." }`

#### GET `/api/admin/reports`

列表. Query: `?type=&page=&limit=`. 默认 `limit=20`, 上限 `100`.

返回:
```ts
{
  jobs: ReportSummary[];   // 含 params 字段 (admin 可见)
  total: number;
}
```

#### GET `/api/admin/reports/[id]`

单条调度详情. 返回 `{ job: CollectionJob }` (含 params). 404 `{ error: "not found" }`.

#### PATCH `/api/admin/reports/[id]`

修改 cron 或 params. 入参 `{ cron?, params? }`. 至少一项必传.

行为:
1. 加载 job, 校验存在
2. 校验新 cron/params 合法 (同 POST)
3. `prisma.collectionJob.update({ where: { id }, data: { cron?, params?, scheduledAt: cron ? nextCronDate(cron) : undefined } })`
4. **不**重新触发已 pending 的下一次运行; 已 running 的不允许改 params (400 `cannot modify running job`)

#### DELETE `/api/admin/reports/[id]`

删除调度 + 物理删除 artifactPath 文件 (若存在).

行为:
1. 加载 job, 校验存在
2. 若 status=running → 400 `cannot delete running job` (需先等完成或人工 kill)
3. 若 artifactPath 存在且文件存在 → `fs.unlink(artifactPath)` (失败不阻塞, 记 error)
4. `prisma.collectionJob.delete({ where: { id } })`
5. 返回 `200 { deleted: true }`

注: 若用户想保留历史产出但停调度, 可 PATCH 把 cron 改成永不命中 (如 `0 0 31 2 *` — 2 月 31 日) 或引入 `enabled` 字段. **本阶段不做 enabled 字段**, admin 用 cron trick 或 DELETE 后手工.

#### POST `/api/admin/reports/[id]/run`

立即触发一次, **不**修改原调度. 行为:
1. 加载 job, 校验存在 + status≠running (running 中再触发 → 400 `already running`)
2. 复制 `params` 字段, 创建新 `CollectionJob(taskName=report, trigger=manual, status=pending, parentScheduleId=原 id (仅记录到 logTail, 不入库), params: 复制)`
3. `triggerManual(新 jobId)` 立即入队 JobManager
4. 返回 `200 { job: 新 CollectionJob }`

### 3.2 用户路由 (`requirePermission("report:export")`)

> 实现: 用 `requirePermission("report:export")` 守门; 既有 seed 已给 admin+researcher+viewer 三角色持有该权限.

#### GET `/api/reports`

公开列表 (只显示 status=succeeded 的). Query: `?type=&page=&limit=`.

返回:
```ts
{
  reports: ReportSummary[];  // 不含 params 字段
  total: number;
}
```

#### GET `/api/reports/[id]`

报告详情. 返回 `{ report: ReportSummary }`. 404 `{ error: "not found" }` 或 404 (若 status≠succeeded).

#### GET `/api/reports/[id]/download`

下载 artifact. 行为:
1. 加载 job, 校验 status=succeeded + artifactPath 存在
2. `fs.stat(artifactPath)` → 若文件不存在 404 `{ error: "artifact missing" }`
3. 若 query `?format=xlsx` 强制 xlsx (仅 screener_result 适用, 否则 400); 否则按 Accept header:
   - `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` 且 artifactDir 存在 `<jobId>.xlsx` → 流 xlsx
   - 其他 → 流 `<jobId>.<ext>` 默认
4. `Content-Type` 按 artifactMime 字段; `Content-Disposition: attachment; filename="<jobId>.<ext>"`; `Content-Length` 按 stat.size
5. 用 `fs.createReadStream(path).pipe(NextResponse 的 body)` 或 `new Response(stream)` 包装

### 3.3 ReportSummary 类型

```ts
// 共享类型, 定义在 platform/src/types/reports.ts
export type ReportType =
  | "stock_research"
  | "screener_result"
  | "watchlist_snapshot"
  | "market_summary";

export type ReportStatus = "pending" | "running" | "done" | "failed";

export interface ReportSummary {
  id: number;
  type: ReportType;
  status: ReportStatus;          // 实际 enum: "pending" | "running" | "done" | "failed"
  scheduledCron: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
  error: string | null;
  startedAt: string | null;     // ISO
  finishedAt: string | null;    // ISO
  createdAt: string;            // ISO
  createdBy: { id: number; username: string } | null;
}

export interface ReportSummaryWithParams extends ReportSummary {
  params: object | null;        // admin only
}
```

### 3.4 错误码矩阵

| 场景                                  | Status | Body                                  |
|---------------------------------------|--------|---------------------------------------|
| 业务保护 (cron/params/type/dup)       | 400    | `{ error, field? }`                   |
| authed but missing permission         | 500    | `requirePermission` throws (Phase 8)  |
| 未登录                                 | 500    | 同上 (Phase 8 行为)                  |
| 不存在 (GET/PATCH/DELETE/download)    | 404    | `{ error: "not found" }`              |
| artifact 文件丢失                     | 404    | `{ error: "artifact missing" }`       |
| artifact dir 缺 xlsx 但 Accept 要求   | 400    | `{ error: "xlsx not available" }`     |
| Python 脚本 fail (status=failed)      | —      | `error` 字段含 stderr 后 4KB          |
| 类型不在白名单                         | 400    | `{ error: "unknown report type" }`    |

---

## §4 UI 与权限

### 4.1 新增页面

#### `/reports` (全体登录用户)

文件: `platform/src/app/(dashboard)/reports/page.tsx` (server component) + `ReportsBrowsePage.tsx` (client component)

布局:
- 顶部: Title "报告中心" + 4 个 Tab (全部 / 个股研究 / 选股结果 / 自选股快照 / 市场摘要)
- Tab 内容: antd Table
  - 列: 类型 (Tag) / 状态 (Tag: 成功绿色, 失败红色) / 大小 (如 "1.2 MB") / 创建人 / 创建时间 / 下载按钮
  - 分页 (默认 20/页, 跳页)
- 空态: "暂无报告"
- 加载态: skeleton

下载按钮:
- 成功: 主按钮 "下载 CSV" / "下载 PDF" / "下载 XLSX" (按 type 与可用文件动态文案)
- 点击 → `<a href="/api/reports/<id>/download" download>` 或 `window.open(url)` (后者避免长下载阻塞当前页)

服务端 page.tsx: `getCurrentUser()` → null 时 `redirect("/login")`; 否则渲染 `<ReportsBrowsePage user={user} />`.

#### `/admin/reports` (admin only)

文件: `platform/src/app/(dashboard)/admin/reports/page.tsx` + `SchedulesPage.tsx` + `ScheduleFormModal.tsx`

布局:
- 顶部: Title "报告调度" + "新建调度" 按钮 (右上)
- 主体: antd Table, 列: 类型 / cron 表达式 / 下次运行时间 / 上次状态 / 上次产物大小 / 操作 (编辑 / 立即跑 / 删除)
- 操作:
  - 编辑 → 打开 Modal (type 不可改, 仅 cron + params)
  - 立即跑 → POST `/api/admin/reports/[id]/run` → toast "已入队"
  - 删除 → Popconfirm → DELETE

Modal `ScheduleFormModal`:
- 字段: type (Select, 4 选 1, 创建后只读) / cron (Input + "测试下次" 按钮, 显示 `nextCronDate(cron)`) / params 表单 (按 type conditional render)
- 4 种 params 表单:
  - `stock_research`: `<Select mode="multiple" maxCount={10}>` + remote search `/api/stocks/search`; 校验 6 位数字
  - `screener_result`: `<Input.TextArea>` 粘贴完整 JSON + "校验 JSON" 按钮; 仅在 JSON.parse 不抛时启用"保存"
  - `watchlist_snapshot`: `<Radio.Group>` ("全部" / "指定用户"); "指定用户" 模式下显示 Select remote search 用户
  - `market_summary`: `<Radio.Group>` ("昨日" / "指定日期"); "指定日期" 模式下显示 DatePicker (禁用未来)
- 保存按钮: 调 POST/PATCH `/api/admin/reports`

服务端 page.tsx: `getCurrentUser()` → 无 `report:config` 权限 → `redirect("/dashboard")`.

### 4.2 菜单项 (改 DashboardShell.tsx)

DashboardShell.tsx:25 已存在 `/reports` 项 (`perm: "report:export"`, 显示名"报告中心"), 本阶段**不**改. 仅追加 `/admin/reports`:

```tsx
// 在 /users 之后插入 (在现有 /reports 项之后):
{ key: "/admin/reports", icon: <ScheduleOutlined />, label: <Link href="/admin/reports">报告调度</Link>, perm: "report:config" },
```

import 加 `ScheduleOutlined`.

### 4.3 权限码语义回顾

| 权限码          | 持有角色                       | 用在哪个 API                                                |
|-----------------|--------------------------------|-------------------------------------------------------------|
| `report:config` | admin                          | `/api/admin/reports/*` (6 个)                               |
| `report:export` | viewer / researcher / admin    | `/api/reports/*` (3 个) + 守 `/reports` 页面与 `/api/reports/*` |

> 注: 既有的 `report:export` 权限码语义从"导出报告 (占位)" 改为"浏览与下载报告"; 既有的 `/reports` 菜单项 (perm: report:export) 自动启用.

### 4.4 与 Phase 10a 的对齐

- 同一 antd 风格 (Card 包裹, Modal centered, Table 带 pagination)
- 同一 perm 过滤逻辑 (`user.permissions.includes(perm)`)
- 同一 server-component-redirect-null-user 模式
- 同一 getCurrentUser / requirePermission 调用约定
- 不引入新的 npm 包

### 4.5 status 字段值

> 实际 CollectionJob.status enum 在 job-manager.ts 是 `pending | running | done | failed`. 本阶段报告 spec 文档统一使用 `done` (而非 `succeeded`), 与代码一致. UI 列表页可把 `done` 翻译为 "已完成" 显示, `failed` 显示为 "失败".

---

## §5 Python 渲染脚本 (`scripts/generate_report.py`)

### 5.1 文件与依赖

`scripts/requirements.txt`:
```
reportlab>=4.0
matplotlib>=3.8
pandas>=2.0
openpyxl>=3.1
pyarrow>=14.0       # 读 parquet
```

字体: `scripts/fonts/NotoSansSC-Regular.otf` (OpenType 字体文件). 来源: Google Noto Fonts (OFL 协议). 缺失 → fail-fast `{"error": "missing font scripts/fonts/NotoSansSC-Regular.otf"}` 写到 `CollectionJob.error`.

### 5.2 CLI 协议

```
python scripts/generate_report.py --job-id <int> --params '<json>'
```

参数:
- `--job-id`: 必填, 用于构建 `data/reports/<YYYY-MM>/<jobId>.<ext>` 路径
- `--params`: 必填, JSON 字符串, 内含 `type` 与 type-specific 字段

stdout 协议:
- 进度日志: 普通行 (Node 收集到 logTail)
- 渲染成功末行: `ARTIFACT_PATH=<absolute path>`
- 渲染失败: 进程 exit 1, stderr 进 error 字段

### 5.3 内部结构

```python
def main():
    args = parse_args()  # --job-id, --params
    params = json.loads(args.params)
    ensure_font_exists()       # fail-fast
    ensure_data_dir_exists()   # data/reports/<YYYY-MM>/
    report_type = params["type"]

    if report_type == "stock_research":
        render_stock_research(args.job_id, params)
    elif report_type == "screener_result":
        render_screener_result(args.job_id, params)  # 输出 csv + xlsx
    elif report_type == "watchlist_snapshot":
        render_watchlist_snapshot(args.job_id, params)
    elif report_type == "market_summary":
        render_market_summary(args.job_id, params)
    else:
        raise ValueError(f"unknown report type: {report_type}")

def render_stock_research(job_id, params):
    """单 PDF, 每只股票一个 section, 含 K 线图 + 调整后价格图 + 关键指标表."""
    codes = params["codes"]
    validate_codes(codes)  # 1-10, 6 位数字

    output_path = build_path(job_id, "pdf")
    c = canvas.Canvas(str(output_path), pagesize=A4)
    register_chinese_font()
    for code in codes:
        stock = load_stock_meta(code)        # data/stock_list.parquet
        daily = load_daily(code, days=260)   # data/daily/<code>.parquet
        adjust = load_adjust(code)           # data/adjust_factors/<code>.parquet (可能 None)

        # 标题
        draw_title(c, f"{code} {stock.displayName}")

        # K 线图 + MA 叠加
        kline_img_path = render_kline_matplotlib(daily, adjust)
        draw_image(c, kline_img_path, x=1*cm, y=...)

        # 关键指标表
        draw_metrics_table(c, [("最新价", ...), ...])

        # 调整后价格对比图 (前复权 vs 不复权)
        if adjust is not None:
            adj_img_path = render_adjust_compare(daily, adjust)
            draw_image(c, adj_img_path)

        c.showPage()
    c.save()
    emit_artifact_path(output_path)
```

(其他 3 个 `render_*` 类似结构, 篇幅从略.)

### 5.4 关键工具函数

```python
def build_path(job_id: int, ext: str) -> Path:
    month_dir = REPO_ROOT / "data" / "reports" / datetime.now(timezone.utc).strftime("%Y-%m")
    month_dir.mkdir(parents=True, exist_ok=True)
    return month_dir / f"{job_id}.{ext}"

def emit_artifact_path(path: Path):
    print(f"ARTIFACT_PATH={path.resolve()}", flush=True)

def register_chinese_font():
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    font_path = REPO_ROOT / "scripts" / "fonts" / "NotoSansSC-Regular.otf"
    if not font_path.exists():
        raise FileNotFoundError(f"missing font {font_path}")
    pdfmetrics.registerFont(TTFont("NotoSansSC", str(font_path)))
```

### 5.5 数据读取

- parquet 读: `pyarrow.parquet.read_table(path).to_pandas()`
- 全市场聚合 (`market_summary`): 遍历 `data/daily/*.parquet` (3,279 文件) — 用 `pathlib.Path.glob("*.parquet")` + `pyarrow` 流式. v1 简化: 全量读入 pandas DataFrame concat, 内存假设 ~3,000 文件 × 250 行 × 10 列 ≈ ~30MB, 可接受. 后续如内存不够改 lazy frame (pyarrow `read_table` 不 to_pandas).
- watchlist 读: `prisma` (Node 端) 还是直接 MySQL (Python 端)? **直接 MySQL** 用 `pymysql` 或 `sqlalchemy`; 避免 Node-Python 频繁 IPC. 加 `pymysql` 到 requirements.txt. v1 用 `pymysql` 直连 (轻量).

### 5.6 错误处理

- 任意抛异常 → Python exit 1, stderr 后 4KB 由 Node 写入 `CollectionJob.error`
- 数据缺失 (某只股票没有 daily parquet): `render_stock_research` 内跳过该 code, 在 PDF 加一行 "数据缺失"; 不视为整报告失败 (admin 用 codes 选多只时, 1 只缺失不阻塞其他)

---

## §6 测试矩阵

每完成一个 task, 至少跑下列 curl (端口 `localhost:9001`, admin cookie `/tmp/c-admin.txt`).

### 6.1 T2 schema 迁移后

```
prisma migrate dev --name job_artifact_columns
mysql -e "DESCRIBE CollectionJob"   # 看到 params/artifactPath/artifactSize/artifactMime 4 列
mysql -e "SELECT COUNT(*) FROM Permission WHERE code LIKE 'report:%'"   # = 2
mysql -e "SELECT COUNT(*) FROM RolePermission WHERE permissionCode LIKE 'report:%'"  # = 4 (1 config + 3 view)
npx tsc --noEmit   # exit 0
```

### 6.2 T3 Python 脚本 standalone

```
python scripts/generate_report.py --job-id 99999 --params '{"type":"stock_research","codes":["000001"]}'
ls data/reports/2026-08/99999.pdf   # 存在
# PDF 包含: "000001" "平安银行" + K 线图
file data/reports/2026-08/99999.pdf  # "PDF document, version 1.4" 或类似
```

3 个 type 各跑一次, 验证 stdout 末行 `ARTIFACT_PATH=...` 与实际文件一致.

### 6.3 T4 调度集成 (JobManager 跑通)

```
# 准备: stock_research 调度
curl POST /api/admin/reports -b c-admin.txt -d '{"type":"stock_research","cron":"*/1 * * * *","params":{"codes":["000001"]}}'
# 期望: 201, 返回 job, status=pending

# 等 ~60s, 期望 status=succeeded, artifactPath 已填
curl GET /api/admin/reports/<id> -b c-admin.txt
ls -la data/reports/$(date -u +%Y-%m)/<id>.pdf  # 存在
```

### 6.4 T5 admin API CRUD

```
POST   /api/admin/reports (合法)         → 201
POST   /api/admin/reports (type 不合法)   → 400 unknown report type
POST   /api/admin/reports (cron 烂)        → 400 invalid cron expression
POST   /api/admin/reports (codes 空)       → 400 invalid params field=codes
GET    /api/admin/reports (admin cookie)   → 200 含 jobs
GET    /api/admin/reports (viewer cookie)  → 500 (requirePermission 抛)
PATCH  /api/admin/reports/<id> (cron)      → 200
PATCH  /api/admin/reports/<id> (params)    → 200
PATCH  /api/admin/reports/<id> (运行中)    → 400 cannot modify running job
DELETE /api/admin/reports/<id> (succeeded) → 200 + 文件物理删除
POST   /api/admin/reports/<id>/run         → 200 + 新 jobId 入队
```

### 6.5 T6 user API + download

```
GET    /api/reports (viewer cookie)        → 200, 仅含 status=succeeded
GET    /api/reports (admin cookie)         → 200, 同上 (admin 也走 user API)
GET    /api/reports/<id>                   → 200 report
GET    /api/reports/<id>/download          → 200 stream + Content-Disposition
GET    /api/reports/<id>/download (文件被删) → 404 artifact missing
GET    /api/reports/99999/download         → 404 not found
GET    /api/reports/<id>/download?format=xlsx (watchlist) → 400 xlsx not available
```

### 6.6 T7 UI smoke

- `/dashboard` 渲染 200
- `/reports` (admin) 渲染 200, 含 "下载" 按钮
- `/reports` (viewer) 渲染 200
- `/admin/reports` (admin) 渲染 200, 含 "新建调度" 按钮
- `/admin/reports` (viewer) 307 → `/dashboard`
- 侧边栏菜单: admin 看到 "报告" + "报告调度" 两项; viewer 只看到 "报告"
- 新建调度 Modal: 4 种 type 切换时 params 表单 conditional 切换; 保存后列表新增

### 6.7 T8 E2E (curl, 端到端)

```
# Step 1: admin 登录
curl -c c-admin.txt POST /api/auth/login -d '{"username":"admin","password":"admin"}'   # 200

# Step 2: 建 4 个调度 (cron=每分钟)
for type in stock_research screener_result watchlist_snapshot market_summary; do
  curl -b c-admin.txt POST /api/admin/reports -d "{...}"
done

# Step 3: 等 70s, 期望 4 个都 succeeded
for id in $ID1 $ID2 $ID3 $ID4; do
  curl -b c-admin.txt GET /api/admin/reports/$id
done

# Step 4: viewer 登录, 列报告
curl -c c-viewer.txt POST /api/auth/login -d '{"username":"viewer","password":"viewer"}'  # 200
curl -b c-viewer.txt GET /api/reports   # 含 4 个

# Step 5: 下载每个
for id in $ID1 $ID2 $ID3 $ID4; do
  curl -b c-viewer.txt -o /tmp/r$id.bin GET /api/reports/$id/download
  file /tmp/r$id.bin  # 期望 PDF/CSV/XLSX
done

# Step 6: viewer 调 admin API
curl -b c-viewer.txt GET /api/admin/reports   # 500 (phase 8 carryover)

# Step 7: 清理
curl -b c-admin.txt DELETE /api/admin/reports/$ID1  # 200
ls data/reports/2026-08/$ID1.pdf   # 不存在
```

---

## §7 任务边界 (Out-of-scope, 后续可加)

1. **报告分享/收藏** — 后续 phase
2. **报告对比/diff** — 后续
3. **报告邮件投递** — 无 SMTP 集成, 后续
4. **审计日志** (谁何时下载了哪个) — 后续
5. **基础面数据 (PE/PB/市值) 接入** — 需要新数据源, 后续 phase
6. **实时报价快照接入 watchlist_snapshot** — 需要 Phase 8 realtime daemon 配合, 后续
7. **节假日表完整化** — v1 仅判周末, 后续接入完整节假日列表
8. **cron enabled 开关** — v1 用 cron trick (永不命中) 实现禁用
9. **PDF 预览 (未保存前)** — 后续
10. **大文件下载进度条 / Range 请求** — 后续
11. **报告类型国际化 (i18n)** — 文案中文固定
12. **报告模板编辑器 (admin 自定义 layout)** — 后续
13. **Phase 10c 错误中间件** — `requirePermission` 抛 → 500 仍存在, 后续 phase 修
14. **`render_stock_research` 跳过数据缺失股票的容错** — 本 spec 已说明, 但其他 type 的容错策略以"整体失败"为主, 后续可按 type 加细

---

## §8 风险与缓解

| 风险                                                   | 缓解                                                          |
|--------------------------------------------------------|---------------------------------------------------------------|
| Python 缺字体                                          | 启动时 fail-fast, error 写 DB; 文档要求部署前放置字体文件      |
| Python 与 Node 数据时区错 (UTC vs Asia/Shanghai)       | `market_summary.date` 统一用 Asia/Shanghai; 其他 type 不涉及    |
| 大全市场聚合 (`market_summary`) 内存爆                  | v1 假设 ~30MB 可接受; 后续改 pyarrow lazy / 分块               |
| reportlab 中文字体渲染异常 (某些字形 fallback)          | Noto Sans CJK SC 覆盖 9 万+汉字, A 股标的基本面名字全覆盖     |
| `requirePermission` 抛 → 500                          | 与 Phase 10a 一致, Phase 10c 统一修                            |
| 大 PDF 生成超时 (>5 min)                                | 单只股票 PDF 估计 <10s, 单 report 10 只 <2 分钟; 实际跑过再调 |
| 上传 `NotoSansSC-Regular.otf` 体积 (约 10MB)           | 放 git lfs 或首次构建下载脚本 (本阶段放 git 也可, 二进制 <20MB) |
| `CollectionJob.params` JSON 字段破坏性 schema 演进     | 用 `params.type` 作为 dispatch key, 后续 type 加字段不影响历史 |
| screener_result 的 query schema 与 /api/screener/run 漂移 | 在 `report-params.ts` 里 import screener 的入参类型, 编译期锁 |
| admin "立即跑" 与现有 cron 触发产生并发写入              | `triggerManual` 入队前已经查 status≠running; 并发由 JobManager 单例保护 |

---

## §9 实施拆分 (供 writing-plans 参考)

> 本节仅做范围切分提示, 不写代码. 由 writing-plans skill 进一步拆 task.

1. **T1: Schema 迁移 + 权限 seed + types/reports.ts + report-params.ts + report-types.ts**
   - 加 4 列到 CollectionJob
   - 加 2 个 Permission + 4 个 RolePermission
   - 定义 ReportSummary / ReportType 等共享类型
   - 写 validateReportParams(type, params) 集中校验函数

2. **T2: Python 渲染脚本 `scripts/generate_report.py`**
   - requirements.txt + fonts/NotoSansSC-Regular.otf 放置
   - 4 个 render_* 函数 + CLI arg + stdout 协议
   - standalone 验证 4 种 type 各跑一次产出文件

3. **T3: Node JobManager 扩展 + register "report" taskName**
   - 改 TaskName union
   - 改 logDirFor + buildCommand (签名扩 ctx)
   - Python stdout 末行 ARTIFACT_PATH 解析 + 更新 CollectionJob
   - artifactSize + artifactMime 计算

4. **T4: Admin API 路由** (`/api/admin/reports/*` 6 个)
   - POST / GET / GET [id] / PATCH [id] / DELETE [id] / POST [id]/run
   - 业务保护 400 + 抛 500 行为与 Phase 10a 一致

5. **T5: User API 路由** (`/api/reports/*` 3 个)
   - GET 列表 / GET 详情 / GET download (含 Accept 协商 + format=xlsx)

6. **T6: /admin/reports UI**
   - page.tsx (server) + SchedulesPage.tsx (client)
   - ScheduleFormModal.tsx (4 种 type 表单 conditional)
   - 立即跑 + 编辑 + 删除 交互

7. **T7: /reports UI**
   - page.tsx (server) + ReportsBrowsePage.tsx (client)
   - 4 个 Tab + Table + 下载按钮 (按 type 与可用文件动态文案)

8. **T8: 菜单项 + 端到端 curl 矩阵**
   - DashboardShell 加 2 项
   - 7 步 E2E 验证全链路
   - DB 状态清理

每个 task 独立 commit, 独立 review.

---

## §10 验收清单

- [ ] Prisma 迁移成功, CollectionJob 有 params/artifactPath/artifactSize/artifactMime 4 列
- [ ] Permission 表有 `report:config` + 既有 `report:export`; RolePermission 表 admin 持两者, researcher+viewer 仅持 `report:export`
- [ ] `scripts/generate_report.py --job-id <N> --params '{...}'` 对 4 种 type 各产出正确文件, stdout 末行有 `ARTIFACT_PATH=...`
- [ ] `npx tsc --noEmit` exit 0
- [ ] `POST /api/admin/reports` 4 种 type 各创建成功; 各类业务保护 400 覆盖
- [ ] `DELETE /api/admin/reports/[id]` 物理删除 artifactPath 文件
- [ ] `POST /api/admin/reports/[id]/run` 立即触发新 jobId 入队
- [ ] `GET /api/reports` 仅显示 status=succeeded; viewer + admin 都能访问
- [ ] `GET /api/reports/[id]/download` 流式返回文件 + 正确 Content-Type + Content-Disposition
- [ ] screener_result 的 Accept header 协商 xlsx 工作正常; ?format=xlsx query 也工作
- [ ] artifact 文件被人工删除后, download 返回 404 `artifact missing`
- [ ] `/reports` 与 `/admin/reports` 页面在 admin 下都渲染 200
- [ ] `/admin/reports` 在 viewer 下 307 → `/dashboard`
- [ ] 侧边栏菜单按 perm 正确显示/隐藏 "报告" 与 "报告调度"
- [ ] 4 种 ScheduleFormModal 切换 type 时 params 表单 conditional 切换
- [ ] E2E 8 步全部 PASS; DB 状态已清理
- [ ] 没有任何 npm 新依赖; Python 仅新增 reportlab/matplotlib/pandas/openpyxl/pyarrow/pymysql 6 个包

---

> **本 spec 至此完整.** 请审阅, 任意问题/调整告诉我; 通过后我调用 writing-plans 写实施计划 (会再拆 6-8 个 task, 每个独立可测).