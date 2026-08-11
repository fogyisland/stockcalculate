# 阶段 2 设计：数据浏览（股票列表 + K 线）

日期：2026-08-11
对应阶段：阶段 2
对应原 spec：`docs/superpowers/specs/2026-08-10-stock-data-platform-design.md`

## 目标

阶段 1 已完成工程脚手架和认证。本阶段实现数据浏览的两大核心页面：

1. **股票列表页** `/data`：4900+ 只股票列表，支持按市场、代码/名称筛选，后端分页
2. **单只 K 线页** `/data/[code]`：OHLC + 成交量 + MA5/10/20/60，支持日期范围和复权切换

通过 DataService（DuckDB）查询现有 Parquet 数据，不导入 MySQL。

## 范围

### 包含

- DataService（in-process DuckDB 单例）
- 4 个 API：`/api/stocks`, `/api/stocks/:code`, `/api/stocks/:code/daily`, `/api/stocks/:code/minute`
- 2 个前端页面（列表 + K 线）
- 复权因子 on-demand 拉取（BaoStock）+ 本地缓存到 `data/adjust_factors/<code>.parquet`
- 菜单「数据浏览」入口已存在（dashboard 阶段就放好了），无需新增

### 不包含

- 选股器、回测、因子分析、实时行情、采集管理、报告
- 前复权/后复权算法（仅做因子缓存，复权计算逻辑在本阶段实现，但不引入技术指标分析）
- 分钟线 K 线图（API 暴露了 `/api/stocks/:code/minute`，但本阶段不渲染分钟 K 线 UI）
- 数据导出、对比、收藏、分享
- 任何对 Parquet 的写入或更新

## 技术选型

| 项 | 选型 | 说明 |
|---|---|---|
| DuckDB | `@duckdb/node-api`（v1.x） | 官方新版，async API，in-process，预编译二进制 |
| 图表 | `echarts` + `echarts-for-react` | K 线 + 折线 + 柱状（成交量） |
| 复权因子源 | BaoStock `query_history_adjust_factor` | 与日线数据源一致；首次访问 lazy 拉取 |
| 复权算法 | 前复权 `raw × latestFactor / currentFactor` | 经典实现，保证最新日价格不变 |
| 路由 runtime | Node.js | DuckDB 需要 Node 原生模块，不能用 edge |

**Fallback**：若 `@duckdb/node-api` 在 Windows 安装失败，降级到 `duckdb` CLI 走 `child_process` 调用 `duckdb -c "..."`。本阶段先试官方绑定。

## 架构

```
┌──────────────┐        ┌─────────────────────┐        ┌──────────────┐
│  Next.js     │ fetch  │  Route Handler      │ call   │ DataService  │
│  Client      │ ─────► │  /api/stocks/*      │ ─────► │ (singleton)  │
│  Component   │        │  Node.js runtime    │        │              │
└──────────────┘        └─────────────────────�        └──────┬───────┘
                                                              │ DuckDB SQL
                                                              ▼
                                                ┌──────────────────────────┐
                                                │ Parquet views:           │
                                                │  - stock_list            │
                                                │  - daily_<code>          │
                                                │  - minute_5m_<code>      │
                                                │  - minute_10m_<code>     │
                                                │  - adjust_factors_<code> │
                                                └──────────────────────────┘
                                                              ▲ 落盘
                                                ┌────────────┴──────────┐
                                                │ BaoStock API          │
                                                │ (lazy, on-demand)     │
                                                └───────────────────────┘
```

## 组件

### 1. DataService

文件：`platform/src/lib/data-service.ts`

```typescript
import { DuckDBInstance } from "@duckdb/node-api";

export interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

export interface DailyBar {
  date: string;       // YYYY-MM-DD
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;     // 成交额（元）
}

export interface MinuteBar {
  datetime: string;   // YYYY-MM-DD HH:MM:SS
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

export interface AdjustFactor {
  date: string;       // YYYY-MM-DD
  factor: number;     // 累计复权因子
}

export interface ListStocksResult {
  items: Stock[];
  total: number;
}

export class DataService {
  private static instance: DataService | null = null;
  private db: DuckDBInstance | null = null;
  private conn: any = null;
  private initialized = false;

  static getInstance(): DataService

  init(): Promise<void>
    // 启动时调用一次
    // 1. 创建 DuckDB 实例
    // 2. 注册 stock_list.parquet 为 view
    // 3. 扫描 data/adjust_factors/*.parquet，注册 view adjust_factors_<code>
    // daily_<code> 和 minute_*_<code> 视图不在 init 时注册；由 getDaily / getMinute 在首次访问时按需注册（lazy view creation）

  listStocks(filter: { market?: string; q?: string; page: number; pageSize: number })
    : Promise<ListStocksResult>

  getStock(code: string): Promise<Stock | null>

  getDaily(code: string, opts: {
    start?: string;
    end?: string;
    adjust?: "none" | "qfq" | "hfq";
  }): Promise<DailyBar[]>
    // 首次访问某 code 时自动注册 daily_<code> view
    // adjust !== "none" 时若 adjust_factors_<code> 不存在则先 fetchAdjustFactors

  getMinute(code: string, period: "5" | "10", date?: string)
    : Promise<MinuteBar[]>

  hasDaily(code: string): boolean   // 同步：检查文件是否存在

  private registerParquetView(table: string, file: string): Promise<void>

  private fetchAdjustFactors(code: string): Promise<AdjustFactor[]>
    // 调 BaoStock，落盘 data/adjust_factors/<code>.parquet，注册 view
}
```

### 2. API 路由

所有路由强制 `await requirePermission("data:read")`。

```typescript
// platform/src/app/api/stocks/route.ts
export async function GET(req: NextRequest) {
  await requirePermission("data:read");
  const { market, q, page = "1", pageSize = "20" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const result = await dataService.listStocks({
    market,
    q,
    page: Number(page),
    pageSize: Math.min(Number(pageSize), 100)
  });
  return NextResponse.json(result);
}

// platform/src/app/api/stocks/[code]/route.ts
export async function GET(_req, { params }) {
  await requirePermission("data:read");
  const { code } = await params;
  const stock = await dataService.getStock(code);
  if (!stock) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ stock, hasDaily: dataService.hasDaily(code) });
}

// platform/src/app/api/stocks/[code]/daily/route.ts
export async function GET(req, { params }) {
  await requirePermission("data:read");
  const { code } = await params;
  const { start, end, adjust = "none" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const bars = await dataService.getDaily(code, {
    start, end, adjust: adjust as "none" | "qfq" | "hfq"
  });
  return NextResponse.json({
    bars,
    note: bars.length === 0 ? "no data" : undefined
  });
}

// platform/src/app/api/stocks/[code]/minute/route.ts
export async function GET(req, { params }) {
  await requirePermission("data:read");
  const { code } = await params;
  const { period = "5", date } = Object.fromEntries(req.nextUrl.searchParams);
  const bars = await dataService.getMinute(code, period as "5" | "10", date);
  return NextResponse.json({ bars });
}
```

### 3. 前端页面

**列表页**：

```text
platform/src/app/(dashboard)/data/
├─ page.tsx                        Server Component：getCurrentUser + 校验，渲染 <DataListPage />
└─ DataListPage.tsx                "use client"
   - antd Form + Input (搜索) + Select (市场)
   - antd Table (columns: code, name, market, industry, list_date, 操作→跳转)
   - 分页 (page, pageSize)
   - useEffect → fetch /api/stocks
   - 行点击 → router.push(`/data/${record.code}`)
```

**K 线页**：

```text
platform/src/app/(dashboard)/data/[code]/
├─ page.tsx                        Server Component：getCurrentUser + getStock(code)，渲染 <KLinePage />
└─ KLinePage.tsx                   "use client"
   - 顶部信息：股票名 + 行业 + 上市日期
   - DatePicker.RangePicker (默认最近 1 年)
   - Select 复权 (不复权/前复权/后复权)
   - ECharts：上图 K 线（蜡烛）+ MA5/10/20/60，下图成交量柱状图
   - useEffect → fetch /api/stocks/:code/daily，setOption
```

### 4. 文件清单

**新增**：

| 路径 | 类型 | 说明 |
|---|---|---|
| `platform/src/lib/data-service.ts` | 服务 | DataService 单例 |
| `platform/src/app/api/stocks/route.ts` | API | 列表 |
| `platform/src/app/api/stocks/[code]/route.ts` | API | 元数据 |
| `platform/src/app/api/stocks/[code]/daily/route.ts` | API | 日线 |
| `platform/src/app/api/stocks/[code]/minute/route.ts` | API | 分钟线 |
| `platform/src/app/(dashboard)/data/page.tsx` | 页面 Server | 列表入口 |
| `platform/src/app/(dashboard)/data/DataListPage.tsx` | 页面 Client | 列表 UI |
| `platform/src/app/(dashboard)/data/[code]/page.tsx` | 页面 Server | K 线入口 |
| `platform/src/app/(dashboard)/data/[code]/KLinePage.tsx` | 页面 Client | K 线 UI |

**修改**：

| 路径 | 修改 |
|---|---|
| `platform/package.json` | 加 `@duckdb/node-api`、`echarts`、`echarts-for-react` |
| `platform/src/app/(dashboard)/DashboardShell.tsx` | 「数据浏览」菜单已对，无需改 |

**数据落盘**（运行时新增，不进 git）：

| 路径 | 说明 |
|---|---|
| `data/adjust_factors/<code>.parquet` | 复权因子缓存（首次访问时生成） |

## 数据流

### 列表查询

```
用户输入 "600" + 选 "上交所"
  → DataListPage: setState({ q: "600", market: "SH", page: 1 })
  → useEffect: GET /api/stocks?market=SH&q=600&page=1&pageSize=20
    → route: requirePermission("data:read")
    → DataService.listStocks({ market: "SH", q: "600", page: 1, pageSize: 20 })
      → DuckDB: SELECT code, name, market, industry, list_date, status
                 FROM stock_list
                 WHERE market = 'SH' AND (code LIKE '%600%' OR name LIKE '%600%')
                 ORDER BY code
                 LIMIT 20 OFFSET 0
    → 返回 { items: [...20条], total: N }
  → DataListPage: setState({ items, total })
  → antd Table 渲染
```

### K 线查询（含复权）

```
用户访问 /data/600000，选「前复权」
  → KLinePage: useState({ adjust: "qfq" }), useEffect 触发 fetch
  → GET /api/stocks/600000/daily?adjust=qfq&start=...&end=...
    → DataService.getDaily("600000", { adjust: "qfq", start, end })
      1. hasDaily("600000") === true
      2. 检查 data/adjust_factors/600000.parquet
         - 不存在：调 BaoStock query_history_adjust_factor
           → baostock.login()
           → rs = baostock.query_history_adjust_factor(...)
           → 转为 DataFrame
           → pyarrow 写 parquet
           → 注册 view adjust_factors_600000
         - 存在：直接用
      3. DuckDB:
         SELECT
           d.date, d.open, d.high, d.low, d.close, d.volume, d.amount,
           COALESCE(af.factor, 1.0) AS factor
         FROM daily_600000 d
         LEFT JOIN adjust_factors_600000 af ON d.date = af.date
         WHERE d.date BETWEEN start AND end
         ORDER BY d.date
      4. Node 端应用复权：
         - 获取 latest_factor（最新日期的 factor）
         - 对每行：qfq_price = raw × latest_factor / current_factor
         - 返回调整后的 OHLC + volume（成交量不调整）
  → 返回 { bars: [{date, open, high, low, close, volume}, ...] }
  → KLinePage: echarts.setOption({
       xAxis: dates,
       series: [
         { type: "candlestick", data: [open, close, low, high] },
         { type: "line", name: "MA5", data: ma5 },
         { type: "line", name: "MA10", data: ma10 },
         { type: "line", name: "MA20", data: ma20 },
         { type: "line", name: "MA60", data: ma60 }
       ]
     })
  → 计算 MA（前端算）：拿到 bars 后用滚动窗口算 MA5/10/20/60，加到 ECharts series
```

## 错误处理

| 场景 | 处理 |
|---|---|
| 列表查询无结果 | `{ items: [], total: 0 }`，UI 显示「无匹配」 |
| 单只股票不存在（`getStock` 返回 null） | API 404，UI 显示「股票不存在」 |
| 日线文件缺失 | `getDaily` 返回 `[]`，API 返回 `{ bars: [], note: "no data" }`，UI 显示「暂无数据，请先采集」 |
| BaoStock 拉因子失败 | `fetchAdjustFactors` 抛出 → `getDaily` 在 adjust !== "none" 时返回 `[]` + warn log，API 返回 `{ bars: [], note: "adjust factor fetch failed" }`，UI 显示「复权因子获取失败」 |
| DuckDB 连接失败 | 启动 `init()` 抛出 → 服务 500；API 返回 503 |
| 参数非法（pageSize > 100） | API clamp 到 100 |

所有错误日志走 `console.warn` 或 `console.error`，不进 MySQL（本阶段无日志表）。

## 接口签名一致性

- `requirePermission("data:read")` 已存在（`platform/src/lib/auth.ts`）
- `NextRequest` / `NextResponse` 已有 Next 15 导入规范
- 所有 `params` 必须 `await`（Next 15 异步签名）
- 所有 Server Component + antd → 必须拆 Client Component（已在 memory 记录）

## 验证

每完成一个 task 后：

1. `cd platform && npm run tsc` 无错误
2. dev server 跑起来，浏览器/curl 验证
3. 关键场景：

- `GET /api/stocks?market=SH&q=600&page=1` → 200 + 列表
- `GET /api/stocks/600000` → 200 + 元数据 + `hasDaily: true`
- `GET /api/stocks/600000/daily?adjust=qfq` → 200 + 调整后 OHLC + volume
- `GET /api/stocks/600000/daily?adjust=none` → 200 + 原始价
- `GET /api/stocks/999999/daily` → 200 + `{ bars: [], note: "no data" }`（不存在）
- `GET /api/stocks/600000/daily` → 401（未登录）

浏览器：

- `/data` → 看到表格，搜「600」→ 表格更新
- 点击某行 → `/data/600000` → K 线渲染，含 MA5/10/20/60
- 切复权下拉到「前复权」→ K 线刷新（最新价不变，历史价调整）
- 访问 `/data/002999`（无数据）→ 显示「暂无数据」

## 风险与对策

| 风险 | 对策 |
|---|---|
| `@duckdb/node-api` 在 Windows 装不上 | fallback：`spawn duckdb CLI -c "SQL"`；API 签名不变 |
| DuckDB 视图注册慢（4900+ 个 daily 文件） | 启动时只注册 stock_list + adjust_factors；daily_<code> / minute 首次访问时按需注册（lazy view creation） |
| BaoStock 拉因子网络超时 | 30s 超时；失败时 `getDaily` 降级为 `adjust=none` 并返回 warn |
| ECharts 在 React 19 下报错 | 用 `echarts-for-react` v3.x（兼容 React 19） |
| Parquet 文件被采集脚本并发写 | 读时 DuckDB 会拿到部分写入；本阶段只读已有数据，不与采集脚本强一致 |
| DuckDB 进程内单例 vs Next.js dev hot reload | 用 `globalThis.__dataService` 缓存，避免 HMR 时反复创建 |

## 不在范围内（明确）

- 分钟线 K 线 UI（API 暴露，不渲染）
- 复权因子缓存清理/重拉机制（手动删 `data/adjust_factors/<code>.parquet` 即可）
- 选股器、收藏、对比、导出
- 多用户隔离（所有 researcher+ 看到同样的数据）
- 历史复权因子版本切换（A 股复权因子历史会变，本阶段取最新一次拉的版本）

## 自检

- [x] 所有 file 路径明确
- [x] 所有 API 签名明确（含错误码）
- [x] 复权算法具体（qfq = raw × latest / current）
- [x] DataService 单例 + lazy view 注册
- [x] 不与原 spec 矛盾（在原 spec 的 phase 3+4 范围）
- [x] 不引入未声明的依赖（除 `@duckdb/node-api` / `echarts` / `echarts-for-react`）
- [x] 复权因子落盘路径明确（`data/adjust_factors/<code>.parquet`）
- [x] 错误处理覆盖：空数据 / 缺文件 / 拉因子失败 / DuckDB 失败 / 未登录
