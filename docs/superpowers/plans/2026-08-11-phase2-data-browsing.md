# 阶段 2 实施计划：数据浏览（列表 + K 线）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现 DataService（DuckDB）+ 股票列表页 + K 线日线页，让登录用户能浏览全部 4900+ 只股票的日线数据。

**Architecture:** Next.js Route Handlers（Node runtime）调用 DataService 单例（in-process DuckDB）查询已有 Parquet。复权因子由 Python 子进程（BaoStock）首次访问时 lazy 拉取并缓存。Server Component 只做 auth + 数据获取，antd/ECharts UI 全部在 Client Component 里渲染。

**Tech Stack:** `@duckdb/node-api`（DuckDB v1.x 官方绑定）、`echarts` + `echarts-for-react`（K 线）、BaoStock（Python 子进程拉复权因子）、Next.js 15（已就绪）、Ant Design 5（已就绪）。

## Global Constraints

继承阶段 1 全局约束，并新增：

- **包管理器**：`npm`（无 pnpm），所有 `npm install` 必须带 `--legacy-peer-deps`
- **运行时**：API routes 必须 export `export const runtime = "nodejs"`（DuckDB 需要 Node 原生模块）
- **DuckDB 单例**：用 `globalThis.__dataService` 缓存，避免 Next dev HMR 反复创建
- **视图注册**：`init()` 只注册 stock_list + 已有 adjust_factors；daily_<code> / minute_*_<code> 首次访问时 lazy 注册
- **Server Component + antd**：必须拆成 Server Component（auth/data）+ Client Component（antd UI）。直接 import antd Typography/Layout 等带子组件的复合组件会 500。
- **`params` 必须 `await`**：Next 15 异步签名
- **复权因子缓存**：`data/adjust_factors/<code>.parquet`（不进 git）
- **Python 路径**：本机 `python` 命令可用（BaoStock + pyarrow 已装，复用 `download_daily.py` 环境）

## File Structure

```
platform/
├─ src/
│  ├─ lib/
│  │  └─ data-service.ts                              新建：DataService 单例
│  ├─ app/
│  │  ├─ api/
│  │  │  └─ stocks/
│  │  │     ├─ route.ts                               新建：列表 API
│  │  │     └─ [code]/
│  │  │        ├─ route.ts                            新建：元数据 API
│  │  │        ├─ daily/
│  │  │        │  └─ route.ts                         新建：日线 API
│  │  │        └─ minute/
│  │  │           └─ route.ts                         新建：分钟线 API
│  │  └─ (dashboard)/
│  │     └─ data/
│  │        ├─ page.tsx                               新建：列表 Server Component
│  │        ├─ DataListPage.tsx                       新建：列表 Client Component
│  │        └─ [code]/
│  │           ├─ page.tsx                            新建：K 线 Server Component
│  │           └─ KLinePage.tsx                       新建：K 线 Client Component
└─ package.json                                       修改：加 3 个 deps

scripts/                                               新建：fetch_adjust_factors.py
```

每个文件单一职责：
- `data-service.ts`：所有 DuckDB 查询、BaoStock 因子拉取、Parquet 视图注册
- `route.ts`（API）：薄壳，只做 auth + 参数解析 + 调用 DataService + 返回 JSON
- `page.tsx`（Server）：auth + 拿初始数据 + 渲染 Client Component
- `*Page.tsx`（Client）：所有 antd + ECharts UI + 用户交互 + fetch

---

### Task 1: 安装新依赖（@duckdb/node-api、echarts、echarts-for-react）

**Files:**
- Modify: `platform/package.json`

**Interfaces:**
- 完成后 `platform/node_modules/@duckdb/node-api` 与 `echarts-for-react` 存在

- [ ] **Step 1: 编辑 package.json 加 3 个 deps**

修改 `platform/package.json`，在 `dependencies` 里加：

```json
"@duckdb/node-api": "^1.2.0-alpha.16",
"echarts": "^5.5.0",
"echarts-for-react": "^3.0.2",
```

**注意**：使用 alpha tag 是因为 `@duckdb/node-api` 1.x 仍在 alpha，但已稳定可生产。先 `npm install` 试一下，如果失败再换 `duckdb`（老包）走 CLI fallback。

- [ ] **Step 2: 运行 npm install**

Run: `cd platform && npm install --legacy-peer-deps`

Expected: 三个包都装上。若 `@duckdb/node-api` 装失败（windows prebuilt 缺失），改用 `duckdb@^1.1.3` 并继续（CLI fallback），记入 concerns。

- [ ] **Step 3: 验证 DuckDB 可以启动**

创建 `platform/scripts/test-duckdb.ts`：

```typescript
import { DuckDBInstance } from "@duckdb/node-api";

async function main() {
  const inst = await DuckDBInstance.create();
  const conn = await inst.connect();
  const reader = await conn.runAndReadAll("SELECT 42 AS x");
  console.log("duckdb ok:", reader.getRowObjects());
  await inst.close();
}

main().catch(e => { console.error(e); process.exit(1); });
```

Run: `cd platform && npx tsx scripts/test-duckdb.ts`

Expected: 输出 `[ { x: 42 } ]`

若失败且你已切到 `duckdb` CLI fallback，则改用：

```typescript
import { spawn } from "child_process";
const out = spawn("duckdb", ["-c", "SELECT 42 AS x"]).stdout.toString();
console.log("duckdb cli ok:", out);
```

- [ ] **Step 4: 清理测试脚本 + 提交**

```bash
rm platform/scripts/test-duckdb.ts
cd platform && npm run tsc
git add platform/package.json platform/package-lock.json
git commit -m "feat: add @duckdb/node-api, echarts, echarts-for-react"
```

---

### Task 2: DataService 骨架 + stock_list 视图 + getStock/hasDaily

**Files:**
- Create: `platform/src/lib/data-service.ts`

**Interfaces:**
- Consumes: `data/stock_list.parquet`（已存在）
- Produces:
  ```typescript
  export class DataService {
    static getInstance(): DataService
    init(): Promise<void>
    getStock(code: string): Promise<Stock | null>
    hasDaily(code: string): boolean
  }

  export interface Stock {
    code: string;
    name: string;
    market: "SH" | "SZ" | "BJ";
    industry: string | null;
    list_date: string;
    status: string;
  }
  ```

- [ ] **Step 1: 创建 platform/src/lib/data-service.ts**

```typescript
import { promises as fs } from "fs";
import path from "path";
import { DuckDBInstance } from "@duckdb/node-api";

const DATA_DIR = path.resolve(process.cwd(), "..", "data");
const STOCK_LIST_PATH = path.join(DATA_DIR, "stock_list.parquet");
const DAILY_DIR = path.join(DATA_DIR, "daily");

export interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

interface DataServiceInternal {
  instance: DuckDBInstance;
  conn: any;
  dailyFiles: Set<string>;
}

export class DataService {
  private static instance: DataService | null = null;
  private state: DataServiceInternal | null = null;

  static getInstance(): DataService {
    if (!DataService.instance) {
      DataService.instance = new DataService();
    }
    return DataService.instance;
  }

  async init(): Promise<void> {
    if (this.state) return;

    const cached = (globalThis as any).__dataServiceState as DataServiceInternal | undefined;
    if (cached) {
      this.state = cached;
      return;
    }

    const instance = await DuckDBInstance.create();
    const conn = await instance.connect();

    const sql = `CREATE OR REPLACE VIEW stock_list AS
                 SELECT * FROM read_parquet('${STOCK_LIST_PATH.replace(/\\/g, "/")}')`;
    await conn.run(sql);

    const dailyFiles = new Set<string>();
    try {
      const entries = await fs.readdir(DAILY_DIR);
      for (const entry of entries) {
        if (entry.endsWith(".parquet")) {
          dailyFiles.add(entry.replace(".parquet", ""));
        }
      }
    } catch (e) {
      console.warn("daily dir not found:", DAILY_DIR);
    }

    this.state = { instance, conn, dailyFiles };
    (globalThis as any).__dataServiceState = this.state;
    console.log(`DataService.init done: stock_list + ${dailyFiles.size} daily files cached`);
  }

  async getStock(code: string): Promise<Stock | null> {
    await this.init();
    if (!this.state) throw new Error("DataService not initialized");
    const { conn } = this.state;

    const reader = await conn.runAndReadAll(
      `SELECT code, name, market, industry, list_date, status
       FROM stock_list WHERE code = $1 LIMIT 1`,
      [code]
    );
    const rows = reader.getRowObjects() as any[];
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      code: r.code,
      name: r.name,
      market: r.market,
      industry: r.industry,
      list_date: r.list_date,
      status: r.status
    };
  }

  hasDaily(code: string): boolean {
    return this.state?.dailyFiles.has(code) ?? false;
  }
}

export const dataService = DataService.getInstance();
```

- [ ] **Step 2: 写验证脚本**

创建 `platform/scripts/verify-ds-stock.ts`：

```typescript
import { dataService } from "../src/lib/data-service";

async function main() {
  await dataService.init();
  const stock = await dataService.getStock("600000");
  console.log("stock:", stock);
  console.log("hasDaily(600000):", dataService.hasDaily("600000"));
  console.log("hasDaily(999999):", dataService.hasDaily("999999"));

  const miss = await dataService.getStock("999999");
  console.log("missing:", miss);
}

main().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 3: 运行验证脚本**

Run: `cd platform && npx tsx scripts/verify-ds-stock.ts`

Expected:
```
stock: { code: '600000', name: '浦发银行', market: 'SH', industry: null, list_date: '1999-11-10', status: '在市' }
hasDaily(600000): true
hasDaily(999999): false
missing: null
```

- [ ] **Step 4: 清理 + 提交**

```bash
rm platform/scripts/verify-ds-stock.ts
cd platform && npm run tsc
git add platform/src/lib/data-service.ts
git commit -m "feat: DataService skeleton with stock_list view + getStock + hasDaily"
```

---

### Task 3: DataService.listStocks（分页 + 筛选）

**Files:**
- Modify: `platform/src/lib/data-service.ts`

**Interfaces:**
- Produces:
  ```typescript
  listStocks(filter: {
    market?: string;
    q?: string;
    page: number;
    pageSize: number;
  }): Promise<{ items: Stock[]; total: number }>
  ```

- [ ] **Step 1: 在 data-service.ts 加 listStocks 方法**

```typescript
export interface ListStocksFilter {
  market?: string;
  q?: string;
  page: number;
  pageSize: number;
}

export interface ListStocksResult {
  items: Stock[];
  total: number;
}

// 加到 DataService 类内：

async listStocks(filter: ListStocksFilter): Promise<ListStocksResult> {
  await this.init();
  if (!this.state) throw new Error("DataService not initialized");
  const { conn } = this.state;

  const conditions: string[] = [];
  const params: any[] = [];
  if (filter.market) {
    conditions.push(`market = $${params.length + 1}`);
    params.push(filter.market);
  }
  if (filter.q) {
    conditions.push(`(code LIKE $${params.length + 1} OR name LIKE $${params.length + 2})`);
    params.push(`%${filter.q}%`, `%${filter.q}%`);
  }

  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const offset = (filter.page - 1) * filter.pageSize;

  const totalReader = await conn.runAndReadAll(
    `SELECT COUNT(*) AS n FROM stock_list ${where}`,
    params
  );
  const total = Number((totalReader.getRowObjects() as any[])[0].n);

  const pageReader = await conn.runAndReadAll(
    `SELECT code, name, market, industry, list_date, status
     FROM stock_list ${where}
     ORDER BY code
     LIMIT ${filter.pageSize} OFFSET ${offset}`,
    params
  );

  const items = (pageReader.getRowObjects() as any[]).map(r => ({
    code: r.code,
    name: r.name,
    market: r.market,
    industry: r.industry,
    list_date: r.list_date,
    status: r.status
  }));

  return { items, total };
}
```

- [ ] **Step 2: 验证脚本**

创建 `platform/scripts/verify-ds-list.ts`：

```typescript
import { dataService } from "../src/lib/data-service";

async function main() {
  await dataService.init();

  console.log("--- all SH, page 1 ---");
  let r = await dataService.listStocks({ market: "SH", page: 1, pageSize: 5 });
  console.log("total:", r.total, "items:", r.items.length, "first:", r.items[0]?.code);

  console.log("--- q=600 ---");
  r = await dataService.listStocks({ q: "600", page: 1, pageSize: 5 });
  console.log("total:", r.total, "items:", r.items.length, "first:", r.items[0]?.code);

  console.log("--- market=SH q=600 ---");
  r = await dataService.listStocks({ market: "SH", q: "600", page: 1, pageSize: 5 });
  console.log("total:", r.total, "items:", r.items.length, "first:", r.items[0]?.code);

  console.log("--- empty filter ---");
  r = await dataService.listStocks({ page: 1, pageSize: 5 });
  console.log("total:", r.total, "items:", r.items.length);
}

main().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 3: 运行验证**

Run: `cd platform && npx tsx scripts/verify-ds-list.ts`

Expected（数字根据实际数据）：
```
--- all SH, page 1 ---
total: ~1700 items: 5 first: 600000
--- q=600 ---
total: ~700 items: 5 first: 600000
--- market=SH q=600 ---
total: ~700 items: 5 first: 600000
--- empty filter ---
total: 4927 items: 5
```

- [ ] **Step 4: 清理 + 提交**

```bash
rm platform/scripts/verify-ds-list.ts
cd platform && npm run tsc
git add platform/src/lib/data-service.ts
git commit -m "feat: DataService.listStocks with market/q filter and pagination"
```

---

### Task 4: DataService.getDaily（原始价 + lazy view 注册）

**Files:**
- Modify: `platform/src/lib/data-service.ts`

**Interfaces:**
- Produces:
  ```typescript
  getDaily(code: string, opts: {
    start?: string;
    end?: string;
    adjust?: "none" | "qfq" | "hfq";
  }): Promise<DailyBar[]>

  export interface DailyBar {
    date: string;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    amount: number;
  }
  ```

Task 4 实现 adjust === "none" 的部分，adjust !== "none" 的部分由 Task 5 完成。

- [ ] **Step 1: 加 getDaily 与私有 lazyView 方法**

加到 `data-service.ts`：

```typescript
export interface DailyBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

export interface GetDailyOpts {
  start?: string;
  end?: string;
  adjust?: "none" | "qfq" | "hfq";
}

// 加到 DataService 类内：

async getDaily(code: string, opts: GetDailyOpts): Promise<DailyBar[]> {
  await this.init();
  if (!this.state) throw new Error("DataService not initialized");
  const { conn } = this.state;

  if (!this.hasDaily(code)) return [];

  await this.ensureDailyView(code);

  const conditions: string[] = ["1=1"];
  const params: any[] = [];
  if (opts.start) {
    conditions.push(`date >= $${params.length + 1}`);
    params.push(opts.start);
  }
  if (opts.end) {
    conditions.push(`date <= $${params.length + 1}`);
    params.push(opts.end);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;

  const reader = await conn.runAndReadAll(
    `SELECT date, open, high, low, close, volume, amount
     FROM daily_${code} ${where}
     ORDER BY date`,
    params
  );

  return (reader.getRowObjects() as any[]).map(r => ({
    date: String(r.date).slice(0, 10),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
    amount: Number(r.amount)
  }));
}

private async ensureDailyView(code: string): Promise<void> {
  if (!this.state) throw new Error("DataService not initialized");
  const { conn } = this.state;

  const cached = (this.state as any).registeredDaily as Set<string>;
  if (!cached.has(code)) {
    const file = path.join(DAILY_DIR, `${code}.parquet`).replace(/\\/g, "/");
    await conn.run(
      `CREATE OR REPLACE VIEW daily_${code} AS
       SELECT * FROM read_parquet('${file}')`
    );
    cached.add(code);
  }
}
```

并在 `init()` 里加 `registeredDaily: new Set<string>()` 到 state：

```typescript
this.state = { instance, conn, dailyFiles, registeredDaily: new Set<string>() } as any;
(globalThis as any).__dataServiceState = this.state;
```

- [ ] **Step 2: 验证脚本**

创建 `platform/scripts/verify-ds-daily.ts`：

```typescript
import { dataService } from "../src/lib/data-service";

async function main() {
  await dataService.init();

  console.log("--- 600000 full ---");
  let bars = await dataService.getDaily("600000", {});
  console.log("count:", bars.length, "first:", bars[0], "last:", bars[bars.length - 1]);

  console.log("--- 600000 range 2024 ---");
  bars = await dataService.getDaily("600000", { start: "2024-01-01", end: "2024-12-31" });
  console.log("count:", bars.length, "first:", bars[0], "last:", bars[bars.length - 1]);

  console.log("--- 999999 (no file) ---");
  bars = await dataService.getDaily("999999", {});
  console.log("count:", bars.length);
}

main().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 3: 运行验证**

Run: `cd platform && npx tsx scripts/verify-ds-daily.ts`

Expected:
```
--- 600000 full ---
count: ~5800 first: { date: '2000-...', open: ..., ... } last: { date: '2026-...' }
--- 600000 range 2024 ---
count: ~240 first: 2024-01-02 last: 2024-12-31
--- 999999 (no file) ---
count: 0
```

- [ ] **Step 4: 清理 + 提交**

```bash
rm platform/scripts/verify-ds-daily.ts
cd platform && npm run tsc
git add platform/src/lib/data-service.ts
git commit -m "feat: DataService.getDaily with lazy view registration"
```

---

### Task 5: 复权因子（Python helper + BaoStock + adjust-aware getDaily）

**Files:**
- Create: `scripts/fetch_adjust_factors.py`
- Modify: `platform/src/lib/data-service.ts`

**Interfaces:**
- Produces:
  - Python: `python scripts/fetch_adjust_factors.py <code>` → 落盘 `data/adjust_factors/<code>.parquet` 后退出 0
  - DataService: `getDaily(code, { adjust: "qfq" | "hfq" })` 返回调整后价格

- [ ] **Step 1: 创建 scripts/fetch_adjust_factors.py**

```python
#!/usr/bin/env python3
"""BaoStock 拉取单只股票的复权因子，落盘到 data/adjust_factors/<code>.parquet"""
import sys
from pathlib import Path

import baostock as bs
import pandas as pd


def main():
    if len(sys.argv) != 2:
        print("usage: fetch_adjust_factors.py <code>", file=sys.stderr)
        sys.exit(1)
    code = sys.argv[2] if len(sys.argv) > 2 else sys.argv[1]
    code = sys.argv[1]

    out_dir = Path("data/adjust_factors")
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / f"{code}.parquet"

    if out_file.exists():
        print(f"already exists: {out_file}")
        sys.exit(0)

    lg = bs.login()
    if lg.error_code != "0":
        print(f"login failed: {lg.error_msg}", file=sys.stderr)
        sys.exit(2)

    rs = bs.query_history_adjust_factor(code=code)
    if rs.error_code != "0":
        print(f"query failed: {rs.error_msg}", file=sys.stderr)
        bs.logout()
        sys.exit(3)

    rows = []
    while (rs.error_code == "0") and rs.next():
        rows.append(rs.get_row_data())

    bs.logout()

    if not rows:
        print(f"no adjust factors for {code}", file=sys.stderr)
        sys.exit(4)

    df = pd.DataFrame(rows, columns=rs.fields)
    df = df.rename(columns={"adjustFactor": "factor"})
    df["factor"] = pd.to_numeric(df["factor"], errors="coerce")
    df = df[["dividOperateDate", "factor"]].rename(columns={"dividOperateDate": "date"})
    df["date"] = pd.to_datetime(df["date"]).dt.strftime("%Y-%m-%d")
    df = df.dropna()

    df.to_parquet(out_file, index=False)
    print(f"wrote {len(df)} rows to {out_file}")


if __name__ == "__main__":
    main()
```

- [ ] **Step 2: 测试 Python helper**

Run: `python scripts/fetch_adjust_factors.py 600000`

Expected: 输出 `wrote N rows to data/adjust_factors/600000.parquet`，exit 0

若 `python` 命令不存在，尝试 `python3`。

- [ ] **Step 3: 修改 data-service.ts，加 adjust 感知**

加到 DataService 类内（紧跟 `getDaily` 之后）：

```typescript
async getDaily(code: string, opts: GetDailyOpts): Promise<DailyBar[]> {
  await this.init();
  if (!this.state) throw new Error("DataService not initialized");
  const { conn } = this.state;

  if (!this.hasDaily(code)) return [];

  await this.ensureDailyView(code);

  const conditions: string[] = ["1=1"];
  const params: any[] = [];
  if (opts.start) {
    conditions.push(`date >= $${params.length + 1}`);
    params.push(opts.start);
  }
  if (opts.end) {
    conditions.push(`date <= $${params.length + 1}`);
    params.push(opts.end);
  }
  const where = `WHERE ${conditions.join(" AND ")}`;

  if (opts.adjust && opts.adjust !== "none") {
    const factors = await this.ensureAdjustFactors(code);
    if (factors.length === 0) {
      console.warn(`adjust factor fetch failed for ${code}, returning raw`);
      // fall through to raw
    } else {
      await this.ensureAdjustFactorsView(code);
      const latestFactor = factors[factors.length - 1].factor;
      const reader = await conn.runAndReadAll(
        `SELECT
           d.date, d.open, d.high, d.low, d.close, d.volume, d.amount,
           COALESCE(af.factor, 1.0) AS factor
         FROM daily_${code} d
         LEFT JOIN adjust_factors_${code} af ON d.date = af.date
         ${where.replace("1=1", "1=1")}
         ORDER BY d.date`,
        params
      );
      return (reader.getRowObjects() as any[]).map(r => {
        const cur = Number(r.factor);
        const ratio = opts.adjust === "qfq"
          ? latestFactor / cur
          : cur;
        return {
          date: String(r.date).slice(0, 10),
          open: Number(r.open) * ratio,
          high: Number(r.high) * ratio,
          low: Number(r.low) * ratio,
          close: Number(r.close) * ratio,
          volume: Number(r.volume),
          amount: Number(r.amount)
        };
      });
    }
  }

  const reader = await conn.runAndReadAll(
    `SELECT date, open, high, low, close, volume, amount
     FROM daily_${code} ${where}
     ORDER BY date`,
    params
  );

  return (reader.getRowObjects() as any[]).map(r => ({
    date: String(r.date).slice(0, 10),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
    amount: Number(r.amount)
  }));
}

private async ensureAdjustFactors(code: string): Promise<{ date: string; factor: number }[]> {
  const { promises: fsp } = await import("fs");
  const file = path.join(DATA_DIR, "adjust_factors", `${code}.parquet`);
  try {
    await fsp.access(file);
    const conn = this.state!.conn;
    const reader = await conn.runAndReadAll(
      `SELECT date, factor FROM read_parquet('${file.replace(/\\/g, "/")}') ORDER BY date`
    );
    return (reader.getRowObjects() as any[]).map(r => ({
      date: String(r.date).slice(0, 10),
      factor: Number(r.factor)
    }));
  } catch {
    // not cached, fetch
  }

  return new Promise((resolve, reject) => {
    const { spawn } = require("child_process");
    const proc = spawn("python", ["scripts/fetch_adjust_factors.py", code], {
      cwd: path.resolve(process.cwd(), "..")
    });
    let stderr = "";
    proc.stderr.on("data", d => { stderr += d.toString(); });
    proc.on("close", async code2 => {
      if (code2 !== 0) {
        console.error(`adjust factor fetch failed for ${code}: ${stderr}`);
        resolve([]);
        return;
      }
      try {
        const conn = this.state!.conn;
        const reader = await conn.runAndReadAll(
          `SELECT date, factor FROM read_parquet('${file.replace(/\\/g, "/")}') ORDER BY date`
        );
        const factors = (reader.getRowObjects() as any[]).map(r => ({
          date: String(r.date).slice(0, 10),
          factor: Number(r.factor)
        }));
        resolve(factors);
      } catch (e) {
        reject(e);
      }
    });
  });
}

private async ensureAdjustFactorsView(code: string): Promise<void> {
  if (!this.state) throw new Error("DataService not initialized");
  const { conn } = this.state;
  const cached = (this.state as any).registeredAdjust as Set<string>;
  if (!cached) {
    (this.state as any).registeredAdjust = new Set<string>();
  }
  const set = (this.state as any).registeredAdjust as Set<string>;
  if (!set.has(code)) {
    const file = path.join(DATA_DIR, "adjust_factors", `${code}.parquet`).replace(/\\/g, "/");
    await conn.run(
      `CREATE OR REPLACE VIEW adjust_factors_${code} AS
       SELECT date, factor FROM read_parquet('${file}')`
    );
    set.add(code);
  }
}
```

并在 `init()` 里把 `registeredAdjust: new Set<string>()` 加进 state。

- [ ] **Step 4: 验证脚本**

创建 `platform/scripts/verify-ds-adjust.ts`：

```typescript
import { dataService } from "../src/lib/data-service";

async function main() {
  await dataService.init();

  console.log("--- 600000 raw ---");
  const raw = await dataService.getDaily("600000", { start: "2024-01-02", end: "2024-01-10" });
  console.log(raw);

  console.log("--- 600000 qfq ---");
  const qfq = await dataService.getDaily("600000", { start: "2024-01-02", end: "2024-01-10", adjust: "qfq" });
  console.log(qfq);

  console.log("--- 600000 hfq ---");
  const hfq = await dataService.getDaily("600000", { start: "2024-01-02", end: "2024-01-10", adjust: "hfq" });
  console.log(hfq);

  console.log("--- latest day qfq close should ≈ raw close ---");
  console.log("raw last close:", raw[raw.length - 1].close);
  console.log("qfq last close:", qfq[qfq.length - 1].close);
}

main().catch(e => { console.error(e); process.exit(1); });
```

- [ ] **Step 5: 运行验证**

Run: `cd platform && npx tsx scripts/verify-ds-adjust.ts`

Expected:
- qfq[last].close ≈ raw[last].close（最新日 qfq 价格不变）
- hfq[last].close 与 raw 不同（按因子放大）
- 因子文件已生成 `data/adjust_factors/600000.parquet`

- [ ] **Step 6: 清理 + 提交**

```bash
rm platform/scripts/verify-ds-adjust.ts
cd platform && npm run tsc
git add scripts/fetch_adjust_factors.py platform/src/lib/data-service.ts
git commit -m "feat: BaoStock adjust factor fetch + qfq/hfq adjustment"
```

---

### Task 6: DataService.getMinute + 4 个 API 路由

**Files:**
- Modify: `platform/src/lib/data-service.ts`
- Create: `platform/src/app/api/stocks/route.ts`
- Create: `platform/src/app/api/stocks/[code]/route.ts`
- Create: `platform/src/app/api/stocks/[code]/daily/route.ts`
- Create: `platform/src/app/api/stocks/[code]/minute/route.ts`

**Interfaces:**
- Produces:
  - DataService: `getMinute(code, period, date?) → MinuteBar[]`
  - API:
    - `GET /api/stocks?market=&q=&page=&pageSize=`
    - `GET /api/stocks/:code`
    - `GET /api/stocks/:code/daily?start=&end=&adjust=`
    - `GET /api/stocks/:code/minute?period=&date=`
  - 所有 API 401 if 未登录，403 if 缺 `data:read`，404 if stock 不存在，200 + 数据 otherwise

- [ ] **Step 1: 加 getMinute 到 data-service.ts**

```typescript
export interface MinuteBar {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

// 加到 DataService 类内：

async getMinute(code: string, period: "5" | "10", date?: string): Promise<MinuteBar[]> {
  await this.init();
  if (!this.state) throw new Error("DataService not initialized");
  const { conn } = this.state;

  const file = path.join(DATA_DIR, period === "5" ? "minute_5m" : "minute_10m", `${code}_${period}m.parquet`);
  try {
    await fs.access(file);
  } catch {
    return [];
  }

  const viewName = `minute_${period}m_${code}`;
  const cached = (this.state as any).registeredMinute as Set<string>;
  if (!cached.has(`${period}_${code}`)) {
    await conn.run(
      `CREATE OR REPLACE VIEW ${viewName} AS
       SELECT * FROM read_parquet('${file.replace(/\\/g, "/")}')`
    );
    cached.add(`${period}_${code}`);
  }

  const conditions: string[] = [];
  const params: any[] = [];
  if (date) {
    conditions.push(`time >= $${params.length + 1}::TIMESTAMP AND time < $${params.length + 2}::TIMESTAMP + INTERVAL '1 day'`);
    params.push(date, date);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

  const reader = await conn.runAndReadAll(
    `SELECT time, open, high, low, close, volume, amount FROM ${viewName} ${where} ORDER BY time`,
    params
  );

  return (reader.getRowObjects() as any[]).map(r => ({
    datetime: String(r.time),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    volume: Number(r.volume),
    amount: Number(r.amount)
  }));
}
```

在 `init()` state 里加 `registeredMinute: new Set<string>()`。

**注意**：minute Parquet 实际 schema 用 `time` 还是 `datetime` 需要先确认。如果字段名不同，相应调整 SELECT。Run 一下 `python -c "import pandas as pd; print(pd.read_parquet('data/minute_5m/600000_5m.parquet').columns.tolist())"` 看实际列名。

- [ ] **Step 2: 创建 4 个 API 路由**

`platform/src/app/api/stocks/route.ts`：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  await requirePermission("data:read");
  const { market, q, page = "1", pageSize = "20" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const result = await dataService.listStocks({
    market: market || undefined,
    q: q || undefined,
    page: Math.max(1, Number(page)),
    pageSize: Math.min(100, Math.max(1, Number(pageSize)))
  });
  return NextResponse.json(result);
}
```

`platform/src/app/api/stocks/[code]/route.ts`：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  const stock = await dataService.getStock(code);
  if (!stock) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ stock, hasDaily: dataService.hasDaily(code) });
}
```

`platform/src/app/api/stocks/[code]/daily/route.ts`：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  const { start, end, adjust = "none" } =
    Object.fromEntries(req.nextUrl.searchParams);
  const bars = await dataService.getDaily(code, {
    start,
    end,
    adjust: (adjust as "none" | "qfq" | "hfq") || "none"
  });
  return NextResponse.json({
    bars,
    note: bars.length === 0 ? "no data" : undefined
  });
}
```

`platform/src/app/api/stocks/[code]/minute/route.ts`：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

export async function GET(req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  await requirePermission("data:read");
  const { code } = await ctx.params;
  const { period = "5", date } = Object.fromEntries(req.nextUrl.searchParams);
  const bars = await dataService.getMinute(code, period as "5" | "10", date);
  return NextResponse.json({ bars });
}
```

- [ ] **Step 3: tsc + dev server + curl 验证**

```bash
cd platform && npm run tsc
```

启动 dev server（如未启动）：

```bash
cd platform && npm run dev
```

另开终端：

```bash
rm -f /tmp/cookies.txt
curl -s -c /tmp/cookies.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin"}' > /dev/null

echo "--- /api/stocks ---"
curl -s -b /tmp/cookies.txt "http://localhost:9001/api/stocks?market=SH&q=600&page=1&pageSize=3" | head -c 300
echo ""

echo "--- /api/stocks/600000 ---"
curl -s -b /tmp/cookies.txt http://localhost:9001/api/stocks/600000

echo "--- /api/stocks/600000/daily ---"
curl -s -b /tmp/cookies.txt "http://localhost:9001/api/stocks/600000/daily?start=2024-01-02&end=2024-01-10&adjust=qfq" | head -c 400

echo "--- /api/stocks/999999 ---"
curl -s -b /tmp/cookies.txt -w "\nSTATUS=%{http_code}\n" http://localhost:9001/api/stocks/999999

echo "--- /api/stocks/600000/daily no auth ---"
curl -s -o /dev/null -w "STATUS=%{http_code}\n" "http://localhost:9001/api/stocks/600000/daily"
```

Expected:
- /api/stocks → 200 + `{ items: [...3], total: ~700 }`
- /api/stocks/600000 → 200 + `{ stock: {...}, hasDaily: true }`
- /api/stocks/600000/daily → 200 + `{ bars: [...] }`（含 qfq 调整）
- /api/stocks/999999 → 404
- /api/stocks/600000/daily no auth → 401

- [ ] **Step 4: 提交**

```bash
git add platform/src/lib/data-service.ts platform/src/app/api/stocks/
git commit -m "feat: DataService.getMinute + 4 API routes (stocks, daily, minute, meta)"
```

---

### Task 7: 股票列表页

**Files:**
- Create: `platform/src/app/(dashboard)/data/page.tsx`
- Create: `platform/src/app/(dashboard)/data/DataListPage.tsx`

**Interfaces:**
- Produces: 用户登录后访问 `/data` 看到 antd Table，支持市场下拉、代码/名称搜索、点击行跳到 `/data/<code>`

- [ ] **Step 1: Server Component — page.tsx**

```typescript
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { DataListPage } from "./DataListPage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <DataListPage />;
}
```

- [ ] **Step 2: Client Component — DataListPage.tsx**

```tsx
"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Table, Input, Select, Space, Card } from "antd";
import type { TableProps } from "antd";

interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

export function DataListPage() {
  const router = useRouter();
  const [items, setItems] = useState<Stock[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [market, setMarket] = useState<string | undefined>();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(pageSize)
    });
    if (market) params.set("market", market);
    if (q) params.set("q", q);
    fetch(`/api/stocks?${params}`)
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        setItems(data.items || []);
        setTotal(data.total || 0);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [page, pageSize, market, q]);

  const columns: TableProps<Stock>["columns"] = [
    { title: "代码", dataIndex: "code", width: 100 },
    { title: "名称", dataIndex: "name", width: 150 },
    { title: "市场", dataIndex: "market", width: 80 },
    { title: "行业", dataIndex: "industry", width: 150, render: v => v ?? "-" },
    { title: "上市日期", dataIndex: "list_date", width: 120 },
    { title: "状态", dataIndex: "status", width: 80 }
  ];

  return (
    <Card title="股票列表" extra={
      <Space>
        <Select
          allowClear
          placeholder="市场"
          style={{ width: 120 }}
          value={market}
          onChange={v => { setMarket(v); setPage(1); }}
          options={[
            { value: "SH", label: "上交所" },
            { value: "SZ", label: "深交所" },
            { value: "BJ", label: "北交所" }
          ]}
        />
        <Input.Search
          placeholder="代码或名称"
          allowClear
          style={{ width: 200 }}
          onSearch={v => { setQ(v); setPage(1); }}
        />
      </Space>
    }>
      <Table<Stock>
        rowKey="code"
        loading={loading}
        columns={columns}
        dataSource={items}
        onRow={record => ({
          onClick: () => router.push(`/data/${record.code}`)
        })}
        pagination={{
          current: page,
          pageSize,
          total,
          showSizeChanger: true,
          showTotal: t => `共 ${t} 条`,
          onChange: (p, ps) => { setPage(p); setPageSize(ps); }
        }}
      />
    </Card>
  );
}
```

- [ ] **Step 3: tsc + 浏览器验证**

```bash
cd platform && npm run tsc
```

启动 dev server，访问 `http://localhost:9001/data`：

- 看到股票列表 Table，4900+ 条
- 选「上交所」+ 搜「600」→ 表格缩小到 ~700 条
- 点任意行 → 跳转 `/data/<code>`（该页面此时会 404，符合预期，下个 task 实现）

- [ ] **Step 4: 提交**

```bash
git add "platform/src/app/(dashboard)/data/"
git commit -m "feat: stock list page with market/q filter and pagination"
```

---

### Task 8: K 线页（ECharts + MA + 复权切换）

**Files:**
- Create: `platform/src/app/(dashboard)/data/[code]/page.tsx`
- Create: `platform/src/app/(dashboard)/data/[code]/KLinePage.tsx`

**Interfaces:**
- Produces: `/data/600000` 渲染 ECharts K 线 + 成交量 + MA5/10/20/60，支持日期范围与复权切换

- [ ] **Step 1: Server Component — page.tsx**

```typescript
import { redirect, notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { dataService } from "@/lib/data-service";
import { KLinePage } from "./KLinePage";

export default async function Page({ params }: { params: Promise<{ code: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { code } = await params;
  const stock = await dataService.getStock(code);
  if (!stock) notFound();

  return <KLinePage stock={stock} hasDaily={dataService.hasDaily(code)} />;
}
```

- [ ] **Step 2: Client Component — KLinePage.tsx**

```tsx
"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Card, Space, Select, DatePicker, Button, Spin, Alert, Descriptions } from "antd";
import dayjs, { Dayjs } from "dayjs";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

interface DailyBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

interface Props {
  stock: Stock;
  hasDaily: boolean;
}

function computeMA(bars: DailyBar[], window: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= window) sum -= bars[i - window].close;
    out.push(i >= window - 1 ? sum / window : null);
  }
  return out;
}

export function KLinePage({ stock, hasDaily }: Props) {
  const router = useRouter();
  const [bars, setBars] = useState<DailyBar[]>([]);
  const [loading, setLoading] = useState(false);
  const [adjust, setAdjust] = useState<"none" | "qfq" | "hfq">("none");
  const [range, setRange] = useState<[Dayjs, Dayjs]>([
    dayjs().subtract(1, "year"),
    dayjs()
  ]);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!hasDaily) return;
    let cancelled = false;
    setLoading(true);
    setNote(null);
    const params = new URLSearchParams({
      start: range[0].format("YYYY-MM-DD"),
      end: range[1].format("YYYY-MM-DD"),
      adjust
    });
    fetch(`/api/stocks/${stock.code}/daily?${params}`)
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        setBars(data.bars || []);
        if (data.note) setNote(data.note);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [stock.code, hasDaily, range, adjust]);

  const option = useMemo(() => {
    const dates = bars.map(b => b.date);
    const candle = bars.map(b => [b.open, b.close, b.low, b.high]);
    const volume = bars.map((b, i) => ({
      value: b.volume,
      itemStyle: { color: b.close >= b.open ? "#cf1322" : "#3f8600" }
    }));
    const ma = (w: number) => computeMA(bars, w);

    return {
      title: { text: `${stock.name} (${stock.code})`, left: "center" },
      tooltip: { trigger: "axis", axisPointer: { type: "cross" } },
      legend: { data: ["K线", "MA5", "MA10", "MA20", "MA60"], top: 30 },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      grid: [
        { left: 60, right: 30, top: 80, height: "55%" },
        { left: 60, right: 30, top: "72%", height: "18%" }
      ],
      xAxis: [
        { type: "category", data: dates, scale: true, boundaryGap: false, axisLine: { onZero: false }, splitLine: { show: false }, min: "dataMin", max: "dataMax" },
        { type: "category", data: dates, gridIndex: 1, scale: true, boundaryGap: false, axisLine: { onZero: false }, axisTick: { show: false }, splitLine: { show: false }, min: "dataMin", max: "dataMax" }
      ],
      yAxis: [
        { scale: true, splitArea: { show: true } },
        { scale: true, gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false } }
      ],
      dataZoom: [
        { type: "inside", xAxisIndex: [0, 1], start: 50, end: 100 },
        { show: true, xAxisIndex: [0, 1], type: "slider", bottom: 10, start: 50, end: 100 }
      ],
      series: [
        { name: "K线", type: "candlestick", data: candle },
        { name: "MA5", type: "line", data: ma(5), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "MA10", type: "line", data: ma(10), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "MA20", type: "line", data: ma(20), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "MA60", type: "line", data: ma(60), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "成交量", type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: volume }
      ]
    };
  }, [bars, stock]);

  if (!hasDaily) {
    return (
      <Card title={`${stock.name} (${stock.code})`} extra={<Button onClick={() => router.push("/data")}>返回列表</Button>}>
        <Alert
          type="warning"
          showIcon
          message="暂无数据"
          description="该股票的日线数据尚未采集。请先在采集管理模块触发日线下载任务。"
        />
        <Descriptions style={{ marginTop: 16 }} column={2} size="small">
          <Descriptions.Item label="代码">{stock.code}</Descriptions.Item>
          <Descriptions.Item label="名称">{stock.name}</Descriptions.Item>
          <Descriptions.Item label="市场">{stock.market}</Descriptions.Item>
          <Descriptions.Item label="行业">{stock.industry ?? "-"}</Descriptions.Item>
          <Descriptions.Item label="上市日期">{stock.list_date}</Descriptions.Item>
          <Descriptions.Item label="状态">{stock.status}</Descriptions.Item>
        </Descriptions>
      </Card>
    );
  }

  return (
    <Card
      title={`${stock.name} (${stock.code})`}
      extra={
        <Space>
          <DatePicker.RangePicker
            value={range}
            onChange={v => v && v[0] && v[1] && setRange([v[0], v[1]])}
            allowClear={false}
          />
          <Select
            value={adjust}
            onChange={setAdjust}
            style={{ width: 120 }}
            options={[
              { value: "none", label: "不复权" },
              { value: "qfq", label: "前复权" },
              { value: "hfq", label: "后复权" }
            ]}
          />
          <Button onClick={() => router.push("/data")}>返回列表</Button>
        </Space>
      }
    >
      {note && <Alert type="info" showIcon message={note} style={{ marginBottom: 12 }} />}
      {loading ? (
        <div style={{ textAlign: "center", padding: 80 }}><Spin /></div>
      ) : (
        <ReactECharts option={option} style={{ height: 600 }} notMerge={true} lazyUpdate={true} />
      )}
    </Card>
  );
}
```

- [ ] **Step 3: tsc + 浏览器验证**

```bash
cd platform && npm run tsc
```

dev server 已在跑，访问：
- `http://localhost:9001/data/600000` → K 线渲染，4 条 MA + 下方成交量柱状图
- 切换「前复权」→ K 线刷新，最新日 close 应不变
- 切换「后复权」→ close 整体放大
- 调整日期范围 → 数据范围变化
- `http://localhost:9001/data/002999`（无数据）→ 「暂无数据」Alert + 元数据 Descriptions
- `http://localhost:9001/data/999999`（不存在） → 404

- [ ] **Step 4: 提交**

```bash
git add "platform/src/app/(dashboard)/data/[code]/"
git commit -m "feat: K-line page with ECharts, MA5/10/20/60, adjust toggle, range picker"
```

---

### Task 9: 端到端验证

**Files:** 无新增

- [ ] **Step 1: tsc**

```bash
cd platform && npm run tsc
```

Expected: 无输出（exit 0）

- [ ] **Step 2: 全流程 curl**

```bash
rm -f /tmp/cookies.txt

echo "1. Login"
curl -s -c /tmp/cookies.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin"}' -w "\nSTATUS=%{http_code}\n" | tail -3

echo "2. List SH"
curl -s -b /tmp/cookies.txt "http://localhost:9001/api/stocks?market=SH&page=1&pageSize=5" \
  -w "\nSTATUS=%{http_code}\n" | python -c "import sys,json; d=json.loads(sys.stdin.read().split('STATUS=')[0]); print('total:',d['total'],'items:',len(d['items']))"

echo "3. Meta"
curl -s -b /tmp/cookies.txt http://localhost:9001/api/stocks/600000 -w "\nSTATUS=%{http_code}\n"

echo "4. Daily qfq (latest day close = raw close)"
RAW=$(curl -s -b /tmp/cookies.txt "http://localhost:9001/api/stocks/600000/daily?start=2024-12-30&end=2024-12-31&adjust=none")
QFQ=$(curl -s -b /tmp/cookies.txt "http://localhost:9001/api/stocks/600000/daily?start=2024-12-30&end=2024-12-31&adjust=qfq")
echo "raw last close: $(echo $RAW | python -c 'import sys,json; print(json.loads(sys.stdin.read())["bars"][-1]["close"])')"
echo "qfq last close: $(echo $QFQ | python -c 'import sys,json; print(json.loads(sys.stdin.read())["bars"][-1]["close"])')"

echo "5. Missing stock"
curl -s -b /tmp/cookies.txt http://localhost:9001/api/stocks/999999 -w "\nSTATUS=%{http_code}\n"

echo "6. No data stock"
curl -s -b /tmp/cookies.txt http://localhost:9001/api/stocks/002999/daily -w "\nSTATUS=%{http_code}\n"

echo "7. No auth"
curl -s -o /dev/null -w "STATUS=%{http_code}\n" http://localhost:9001/api/stocks

echo "8. Logout + verify protection"
curl -s -b /tmp/cookies.txt -c /tmp/cookies.txt -X POST http://localhost:9001/api/auth/logout -w "\nSTATUS=%{http_code}\n"
curl -s -b /tmp/cookies.txt -o /dev/null -w "STATUS=%{http_code} REDIR=%{redirect_url}\n" http://localhost:9001/data
```

Expected:
- 1: 200
- 2: total > 0
- 3: 200 with stock data
- 4: qfq close ≈ raw close (difference < 0.01)
- 5: 404
- 6: 200 with `{bars: [], note: "no data"}`
- 7: 401
- 8: 200 logout, then 307 → /login

- [ ] **Step 3: 浏览器手动验证清单**

- [ ] `/data` → 看到 4900+ 列表，分页正确（每页 20 条，page 2 显示 21-40）
- [ ] `/data` 选「上交所」+ 搜「600」→ 表格更新
- [ ] 点击任意行 → 跳转 `/data/<code>`
- [ ] `/data/600000` → K 线渲染，4 条 MA 线 + 成交量
- [ ] 切「前复权」→ K 线最新日 close 不变
- [ ] 切「后复权」→ close 整体放大
- [ ] 调整日期范围 → 数据范围更新
- [ ] `/data/002999`（无数据）→ 「暂无数据」
- [ ] `/data/999999`（不存在）→ 404 页面
- [ ] 退出登录后访问 `/data` → 跳转 `/login`

- [ ] **Step 4: 最终 commit**

如有任何修改：

```bash
git add -A
git commit -m "chore: phase 2 e2e verification"
```

如无修改，skip。

---

## Self-Review

**1. Spec 覆盖检查：**

| Spec 章节 | 对应 Task |
|---|---|
| DataService 类骨架 | Task 2 |
| DataService.listStocks | Task 3 |
| DataService.getDaily（raw） | Task 4 |
| DataService.getDaily（adjust） | Task 5 |
| DataService.getMinute | Task 6 |
| fetchAdjustFactors（Python helper） | Task 5 |
| /api/stocks | Task 6 |
| /api/stocks/:code | Task 6 |
| /api/stocks/:code/daily | Task 6 |
| /api/stocks/:code/minute | Task 6 |
| 列表页（Server + Client） | Task 7 |
| K 线页（Server + Client） | Task 8 |
| 复权切换 UI | Task 8 |
| 错误处理（空数据/缺文件/拉因子失败） | Task 5/6/8 |
| E2E 验证 | Task 9 |

**2. 占位符扫描：** 无 TBD/TODO，所有代码块都是完整可执行内容。

**3. 类型一致性：**

- `Stock`、`DailyBar`、`MinuteBar` 在 Task 2/4/6 定义，Task 5/6/7/8 全部使用
- `ListStocksFilter` 在 Task 3 定义，Task 6 API 使用
- `GetDailyOpts` 在 Task 4 定义，Task 5/6 使用
- `dataService` 单例导出名全程一致
- `requirePermission("data:read")` 已在 auth.ts 存在
- `params: Promise<{...}>` 异步签名贯穿 Task 6/8
