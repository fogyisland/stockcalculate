# 阶段 3 设计：数据采集管理

日期：2026-08-11
对应阶段：阶段 3
对应原 spec：`docs/superpowers/specs/2026-08-10-stock-data-platform-design.md`

## 目标

阶段 1-2 已完成认证和数据浏览。本阶段实现**数据采集的可视化管理**：

1. **4 种采集任务的触发**：stock_list / daily / minute / adjust_factors
2. **手动触发** + **cron 定时调度**：UI 都能配
3. **实时进度查询 + 历史日志查看**
4. **修复 10m 上游 schema bug**：使 Phase 2 的 `period=10` 真正可用

通过 Node 端 spawn Python 子进程，复用现有采集脚本（`download_stock_list.py`、`download_daily.py`、`download_minute.py`、`scripts/fetch_adjust_factors.py`），不重写采集逻辑。

## 范围

### 包含

- 4 个任务类型：`stock_list` / `daily` / `minute` / `adjust_factors`
- 每个任务支持「手动触发」和「cron 定时调度」
- 串行执行（同一时刻最多 1 个任务在跑）
- 任务生命周期：`pending → running → done / failed`，持久化到 MySQL
- 实时进度：Node 端读 `data/<dir>/_progress.parquet`（DuckDB），UI 轮询 `/api/jobs/:id/progress`
- 历史日志：Node 端读 `data/<dir>/_download.log`，UI 提供分页查看
- 修复 `download_minute.py` 的 10m 输出 schema bug（统一为 `day` string 列 + `volume/amount` 分离）

### 不包含

- 多 worker 并行（保持串行，避免 BaoStock 限流和磁盘 IO 竞争）
- 任务依赖（DAG）
- 任务取消（已开始的任务无法中断，等其完成）
- 任务结果回滚
- 邮件/钉钉/微信通知
- 任务权限模型升级（admin 跑任务、researcher 只看，权限粒度仅在 API 层 enforce）

## 技术选型

| 项 | 选型 | 说明 |
|---|---|---|
| 子进程 | Node.js `child_process.spawn` | 调 Python 脚本，传参 `--task <name>` |
| 调度 | `setInterval` + 内存中的 cron parser | 单进程内 30s 轮询一次，启动器放在 Next.js 初始化钩子里 |
| Cron 解析 | `cron-parser` npm 包 | 解析 5 字段 cron（含 next-run 计算） |
| 进度读取 | DuckDB 读 `data/<dir>/_progress.parquet` | 复用 Phase 2 的 DataService，加 `getProgress(dir)` 方法 |
| 日志读取 | Node `fs.readFile` 按行分页 | 不进 MySQL，日志大文件流式读 |
| 持久化 | Prisma + MySQL（已有 `CollectionJob` 模型） | 状态、cron、下次运行时间 |
| UI | antd Table + Modal + Form + cron 文本框 | 复用 Phase 2 的"use client"模式 |

## 架构

```
┌──────────────┐        ┌──────────────────────┐        ┌──────────────┐
│  Next.js     │ fetch  │  Route Handler      │ spawn  │  Python      │
│  Client      │ ─────► │  /api/jobs/*        │ ─────► │  subprocess  │
│  Component   │        │  Node.js runtime    │        │              │
└──────────────┘        └─────────────────────┘        └──────┬───────┘
       ▲                          │                          │ write
       │                          ▼                          ▼
       │                  ┌──────────────┐         ┌─────────────────┐
       │ poll /progress   │  JobManager  │         │  data/<dir>/    │
       └──────────────────│  (singleton) │         │  _progress.parq │
                          │  + scheduler │         │  _download.log  │
                          └──────┬───────┘         └─────────────────┘
                                 │ prisma
                                 ▼
                          ┌──────────────┐
                          │   MySQL      │
                          │ CollectionJob│
                          └──────────────┘
```

## 组件

### 1. JobManager（单例）

文件：`platform/src/lib/job-manager.ts`

```typescript
import { spawn, ChildProcess } from "child_process";
import { prisma } from "@/lib/prisma";

export type TaskName = "stock_list" | "daily" | "minute" | "adjust_factors";

export interface JobRecord {
  id: number;
  taskName: TaskName;
  status: "pending" | "running" | "done" | "failed";
  trigger: "manual" | "scheduled";
  cron: string | null;
  scheduledAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  total: number;
  done: number;
  failed: number;
  error: string | null;
  logTail: string;          // 最近 200 行（缓存，API 直接返回）
}

export class JobManager {
  private static instance: JobManager | null = null;
  private currentProc: ChildProcess | null = null;
  private currentJobId: number | null = null;

  static getInstance(): JobManager

  start(): Promise<void>
    // 启动时调用一次
    // 1. 加载所有 cron 任务到内存
    // 2. 启动 setInterval 30s 轮询器
    // 3. 检查是否有 'running' 状态但子进程已死的任务 → 标记 failed

  triggerManual(taskName: TaskName): Promise<JobRecord>
    // 创建 JobRecord(status=pending)，入队到 currentJob

  listJobs(filter?: { taskName?; status?; limit? }): Promise<JobRecord[]>

  getJob(id: number): Promise<JobRecord | null>

  getProgress(id: number): Promise<{ done: number; total: number; failed: number; sample: string[] }>
    // 读 _progress.parquet（DuckDB），返回当前进度
    // 进度为空时读 _download.log 末尾推断

  getLogs(id: number, offset: number, limit: number): Promise<{ lines: string[]; total: number }>
    // 读 _download.log，按行分页

  private runNext(): Promise<void>
    // 从 MySQL 找 status=pending 中最早的 scheduledAt <= now 的任务
    // 如果 currentProc 非空，跳过
    // 否则取一条 → spawn Python → 更新 status=running

  private runOne(jobId: number): Promise<void>
    // spawn `python download_<task>.py` 或 `python scripts/fetch_adjust_factors.py`
    // 监听 stdout → 写 logTail buffer
    // exit code != 0 → status=failed + error message
    // exit code == 0 → status=done

  private tickScheduler(): void
    // 每 30s 调用一次
    // 查 cron 任务表，更新下次 scheduledAt
    // 触发 runNext()

  private parseCronToNext(cron: string, from: Date): Date
    // 用 cron-parser 算下次触发时间
}
```

### 2. Prisma 模型（已存在于 Phase 1 schema）

```prisma
model CollectionJob {
  id          Int       @id @default(autoincrement())
  taskName    String    // stock_list / daily / minute / adjust_factors
  status      String    // pending / running / done / failed
  trigger     String    // manual / scheduled
  cron        String?   // 5 字段 cron，仅 scheduled 有
  scheduledAt DateTime? // 下次执行时间，仅 scheduled 有
  startedAt   DateTime?
  finishedAt  DateTime?
  total       Int       @default(0)
  done        Int       @default(0)
  failed      Int       @default(0)
  error       String?
  logTail     String    @default("")  // 最近 200 行 stdout
  createdAt   DateTime  @default(now())

  logs        CollectionLog[]

  @@index([status, scheduledAt])
  @@index([taskName, status])
}

model CollectionLog {
  id        Int      @id @default(autoincrement())
  jobId     Int
  level     String   // info / warn / error
  message   String
  createdAt DateTime @default(now())
  job       CollectionJob @relation(fields: [jobId], id, onDelete: Cascade)

  @@index([jobId, createdAt])
}
```

注意：`CollectionLog` 用于结构化日志（API 错误、阶段切换），不是 Python stdout 镜像。Python stdout 走 `logTail` 字段缓存（最多 200 行）。

### 3. API 路由

```typescript
// platform/src/app/api/jobs/route.ts
export async function GET(req: NextRequest) {
  await requirePermission("job:run");  // admin
  const { taskName, status, limit = "20" } = Object.fromEntries(req.nextUrl.searchParams);
  const jobs = await jobManager.listJobs({ taskName, status, limit: Number(limit) });
  return NextResponse.json({ jobs });
}

// platform/src/app/api/jobs/[id]/route.ts
export async function GET(_req, { params }) {
  await requirePermission("job:run");
  const { id } = await params;
  const job = await jobManager.getJob(Number(id));
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ job });
}

// platform/src/app/api/jobs/[id]/progress/route.ts
export async function GET(_req, { params }) {
  await requirePermission("job:run");
  const { id } = await params;
  const progress = await jobManager.getProgress(Number(id));
  return NextResponse.json(progress);
}

// platform/src/app/api/jobs/[id]/logs/route.ts
export async function GET(req, { params }) {
  await requirePermission("job:run");
  const { id } = await params;
  const { offset = "0", limit = "100" } = Object.fromEntries(req.nextUrl.searchParams);
  const result = await jobManager.getLogs(Number(id), Number(offset), Number(limit));
  return NextResponse.json(result);
}

// platform/src/app/api/jobs/run/route.ts   ← 手动触发
export async function POST(req: NextRequest) {
  await requirePermission("job:run");
  const { taskName } = await req.json();
  if (!["stock_list", "daily", "minute", "adjust_factors"].includes(taskName)) {
    return NextResponse.json({ error: "invalid taskName" }, { status: 400 });
  }
  const job = await jobManager.triggerManual(taskName);
  return NextResponse.json({ job });
}

// platform/src/app/api/jobs/schedule/route.ts   ← cron 调度
export async function POST(req: NextRequest) {
  await requirePermission("job:run");
  const { taskName, cron } = await req.json();
  // cron 合法性校验（cron-parser 解析成功）
  const job = await jobManager.scheduleCron(taskName, cron);
  return NextResponse.json({ job });
}

export async function DELETE(req: NextRequest) {
  await requirePermission("job:run");
  const { id } = await params;
  await jobManager.cancelSchedule(Number(id));
  return NextResponse.json({ ok: true });
}
```

### 4. DataService 扩展

文件：`platform/src/lib/data-service.ts`（在 Phase 2 基础上加方法）

```typescript
class DataService {
  // ... 既有方法 ...

  async getProgress(dir: "daily" | "minute_5m" | "minute_10m"): Promise<{
    done: number;
    total: number;
    failed: number;
    sample: string[];
  }>
    // 读 data/<dir>/_progress.parquet（如不存在则 done=0, total=0）
    // DuckDB: SELECT COUNT(*) AS done, SUM(failed) AS failed FROM _progress
    //         SELECT COUNT(*) AS total FROM (DISTINCT code FROM stock_list)
    // sample = 最近 5 个完成的 code
}
```

### 5. 前端页面

文件：

- `platform/src/app/(dashboard)/jobs/page.tsx` — Server Component（auth check）
- `platform/src/app/(dashboard)/jobs/JobsPage.tsx` — Client Component

布局：

```
┌─────────────────────────────────────────────────────────────┐
│ 数据采集管理                                                │
├─────────────────────────────────────────────────────────────┤
│ [任务列表 Table]                                            │
│  ID │ 任务类型      │ 状态     │ 触发方式 │ 进度   │ 操作  │
│  12 │ daily         │ running  │ manual  │ 1200/4900 │ 日志  │
│  11 │ minute        │ done     │ manual  │ 10/10    │ 日志  │
│  10 │ adjust_factors│ failed   │ sched  │ -        │ 重跑  │
├─────────────────────────────────────────────────────────────┤
│ [手动触发]                                                  │
│  任务: [stock_list|daily|minute|adjust_factors ▼]            │
│  [立即执行]                                                │
├─────────────────────────────────────────────────────────────┤
│ [定时调度]                                                  │
│  任务: [...]  Cron: [0 2 * * *  ]  [添加]                   │
│  ┌─────────────────────────────────────────────────────┐    │
│  │ daily     0 2 * * *    下次: 2026-08-12 02:00   [删]│    │
│  │ minute    0 3 * * 0    下次: 2026-08-17 03:00   [删]│    │
│  └─────────────────────────────────────────────────────┘    │
└─────────────────────────────────────────────────────────────┘
```

点击「日志」→ Modal 显示滚动日志（轮询 /api/jobs/:id/logs，5s 间隔），含分页按钮。
点击「重跑」→ 调 `/api/jobs/run`，创建新 JobRecord。

### 6. 10m 上游 bug 修复

文件：`download_minute.py`

问题：`resample_10m()` 输出的列名是 `datetime`（不是 `day`），缺失 `amount` 列，volume 是 string 拼接（其实是上游 AKShare 5m 数据的 volume/amount 都是 string 字段）。

修复：

```python
def resample_10m(df: pd.DataFrame) -> pd.DataFrame:
    if df.empty:
        return df
    df = df.copy()
    df["datetime"] = pd.to_datetime(df["day"])
    df = df.set_index("datetime").sort_index()

    am = df.between_time("09:30", "11:30")
    pm = df.between_time("13:00", "15:00")
    parts = []
    for part in (am, pm):
        agg = part.resample("10min", origin="start").agg({
            "open": "first",
            "high": "max",
            "low": "min",
            "close": "last",
            "volume": "sum",
            "amount": "sum",      # 修复：补回 amount
        }).dropna()
        # 修复：列名改回 day（与 5m 一致）
        agg = agg.reset_index().rename(columns={"datetime": "day"})
        parts.append(agg)
    out = pd.concat(parts) if parts else pd.DataFrame()
    return out
```

重新生成 `data/minute_10m/*.parquet`：
- 删旧文件 → 跑 `download_minute.py` 重新生成
- 验证：列名 = `day, open, high, low, close, volume, amount`，类型 = string（与 5m 一致）
- 验证 API：`GET /api/stocks/600000/minute?period=10&date=2024-12-31` 返回非空 bars

## 数据流

### 手动触发

```
用户点「立即执行 daily」
  → POST /api/jobs/run { taskName: "daily" }
    → requirePermission("job:run")
    → jobManager.triggerManual("daily")
      → prisma.collectionJob.create({ status: pending, trigger: manual, ... })
      → 内存队列推入 jobId
    → 立即返回 { job }
  → 客户端轮询 GET /api/jobs?status=running
  → JobManager.runNext() 检测到队列非空 + currentProc 为空
    → spawn python download_daily.py
    → 更新 status = running, startedAt = now
    → 监听 stdout → 缓存到 logTail
  → 客户端轮询 GET /api/jobs/:id/progress
    → DataService.getProgress("daily")
      → DuckDB 读 _progress.parquet → 返回 { done, total, failed, sample }
  → 子进程 exit
    → exit 0 → status = done, finishedAt = now
    → exit != 0 → status = failed, error = stderr tail
```

### 定时调度

```
用户输入 "daily" + "0 2 * * *"
  → POST /api/jobs/schedule { taskName: "daily", cron: "0 2 * * *" }
    → cron-parser 验证合法性
    → prisma.collectionJob.create({ status: pending, trigger: scheduled, cron: "0 2 * * *", scheduledAt: nextRun })
  → UI 列表显示该 cron 任务（含「下次执行时间」）
  → 每 30s JobManager.tickScheduler()
    → 查所有 status=pending AND trigger=scheduled AND scheduledAt <= now
    → 取 earliest → runOne（与手动触发共用）
    → 更新 finishedAt 后 → 重新计算 scheduledAt = next cron run
```

## 错误处理

| 场景 | 处理 |
|---|---|
| 子进程 spawn 失败 | `JobRecord.error = "spawn failed: <msg>"`, status = failed |
| Python 脚本崩溃（非 0 退出） | `error = stderr tail (max 1000 chars)`, status = failed |
| 已有任务在跑时再次触发 | 串行：新任务入队（status=pending, scheduledAt=now），等 current 完成 |
| 调度的 cron 非法 | API 400 `{ error: "invalid cron" }` |
| 调度任务完成时进程崩溃 | 启动器扫描 status=running 且 startedAt > 10min 前的任务 → 标记 failed |
| 10m 重新生成失败 | 不影响其他 3 种任务；UI 显示「minute 重跑失败」 |
| `_progress.parquet` 不存在 | `getProgress` 返回 `{ done: 0, total: 0, failed: 0, sample: [] }` |

## 接口签名一致性

- `requirePermission("job:run")` 已存在（Phase 1 seed）
- `Prisma` 客户端已存在（`platform/src/lib/prisma.ts`）
- `dataService` 单例已存在（Phase 2 Task 2）
- `next/dynamic`、antd sub-components 都在 client component 内
- Node `runtime = "nodejs"` 已用于其他 API
- 已有模型 `CollectionJob` 和 `CollectionLog`（Phase 1 schema），字段需小幅扩展（logTail 字段新增）

## 验证

每完成一个 task 后：

1. `cd platform && npm run tsc` 无错误
2. dev server 跑起来，手动触发 4 种任务各一次
3. 关键场景：

- `GET /api/jobs` → 200 + 任务列表
- `POST /api/jobs/run { taskName: "minute" }` → 200 + 新 JobRecord
- `GET /api/jobs/:id/progress` → 200 + 进度（done/total/failed）
- `GET /api/jobs/:id/logs?offset=0&limit=10` → 200 + 日志片段
- `POST /api/jobs/schedule { taskName: "daily", cron: "0 2 * * *" }` → 200 + 调度记录
- `DELETE /api/jobs/schedule/:id` → 200 + 删除调度
- `POST /api/jobs/run` 未登录 → 401

浏览器：

- `/jobs` → 看到任务列表，可手动触发、可添加/删除 cron
- 点击「日志」→ Modal 显示实时滚动日志（轮询 5s）
- 切到「定时调度」tab → 看到已配置的 cron 任务
- 跑完 minute 后，访问 `/data/600000` → K 线 + period=10 分钟线均可用

## 风险与对策

| 风险 | 对策 |
|---|---|
| 子进程占用句柄不释放 | JobManager 监听 exit 事件后清空 currentProc |
| setInterval 在 Next.js HMR 时重复启动 | 用 `globalThis.__jobManager` 单例 + dev 模式下 init once 标志 |
| cron 表达式非法导致调度卡死 | 调度前用 cron-parser 解析，失败立即返 400 |
| 10m 重新生成耗时长 | 一次性 batch 重跑，不在调度里再跑；进度可查 |
| BaoStock 限流 | 任务串行（已采用），加上 daily 重跑时增量（基于 _progress.parquet） |
| Python 脚本路径在 Windows | `python` 命令，PATH 中已有 |
| MySQL `CollectionLog` 膨胀 | 不存 stdout 镜像，只存结构化事件（API 错误/阶段切换），limit 1000 行 |
| `logTail` 缓存 vs 实时 | logTail 是 best-effort 缓存，权威数据在 `_download.log`，UI 查日志用 `/api/jobs/:id/logs` 流式读 |

## 不在范围内（明确）

- 多 worker 并行（同进程）
- 任务 DAG（task B 等 task A 完成）
- 任务取消（已开始的任务等其完成）
- 实时通知（邮件/钉钉/微信/SSE）
- 任务执行历史归档（MySQL 行不删，按需手动 truncate）
- 任务权限升级（保持 admin:job:run，researcher 不能跑任务）
- 定时调度 UI 的可视化日历（只给 cron 文本框）
- 任务的资源使用监控（CPU/内存）

## 自检

- [x] 所有 file 路径明确
- [x] 所有 API 签名明确（含错误码）
- [x] JobManager 单例 + 串行执行 + 启动器（防 HMR）
- [x] cron 校验用现成库
- [x] 不引入未声明的依赖（仅 `cron-parser`）
- [x] 进度读取复用 Phase 2 的 DuckDB
- [x] 错误处理覆盖：spawn 失败/Python 崩溃/重复触发/cron 非法/进程崩溃/文件缺失
- [x] 10m bug 修复具体到函数级
- [x] 数据流清晰：手动 + 调度两条路径