# Phase 5: 选股器 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现一个 SQL 驱动的股票筛选器，支持 11 个筛选字段（市场/行业/状态/价格/PE/PB/换手/ST/均量/涨跌/名称）+ 结果排序 + 分页 + URL 同步 + localStorage 预设。

**Architecture:** DuckDB 单次大查询（CTE 模式聚合最新行情 + 20 日窗口）+ antd Form + antd Table + Next.js URL 状态同步 + localStorage 预设。

**Tech Stack:** Next.js 15 Server/Client split, antd 5, Prisma, DuckDB (via `dataService`), TypeScript strict.

## Global Constraints

- npm（不是 pnpm），所有安装用 `--legacy-peer-deps`
- Next.js 15：`await params` 异步签名、`runtime = "nodejs"` 用于所有 API
- antd 严禁在 Server Component 直接 import（必须走 Client 包装）
- DataService 单例通过 `globalThis.__dataServiceState` HMR-safe 模式
- API 路由鉴权统一 `requirePermission("screener:run")`（已存在于 seed）
- TypeScript strict — 无 `any`
- 筛选条件默认 AND 组合，无 AND/OR 切换
- 不导出 CSV（Phase 10 留口）
- 不自定义 SQL 编辑器
- localStorage 预设 ≤ 10 条

---

### Task 1: DataService.searchStocks + SQL builder

**Files:**
- Modify: `platform/src/lib/data-service.ts`（添加 `searchStocks` 方法 + `ScreenFilter`, `SortSpec`, `ScreenRow` 类型）
- Test: 用 curl 验证（无单测要求）

**Interfaces (产出):**
```typescript
export interface ScreenFilter {
  market?: "SH" | "SZ" | "BJ";
  industries?: string[];
  status?: string;          // "在市" | "退市" | ...
  lastClose?: [number?, number?];
  lastPe?: [number?, number?];
  lastPb?: [number?, number?];
  lastTurn?: [number?, number?];
  isSt?: 0 | 1;
  avgVolumeN?: [number?, number?];     // 20 日均量
  changePctN?: [number?, number?];     // 20 日涨跌幅
  excludeLimit?: boolean;
  nameSearch?: string;
}

export interface SortSpec {
  field: "code" | "last_close" | "last_pe" | "last_pb" | "last_turn" | "avg_volume" | "change_pct_20d";
  dir: "ASC" | "DESC";
}

export interface ScreenRow {
  code: string;
  name: string;
  market: string;
  industry: string | null;
  last_close: number | null;
  last_pe: number | null;
  last_pb: number | null;
  last_turn: number | null;
  avg_volume: number | null;
  change_pct_20d: number | null;
  is_st: number | null;
}

async searchStocks(filter: ScreenFilter, sort: SortSpec, page: number, pageSize: number): Promise<{ total: number; items: ScreenRow[] }>;
```

**实现要点：**
- 内部 SQL 模板按 spec §SQL 生成策略
- 参数化绑定（防止 SQL 注入）
- 行业 multi-select 用 `INDUSTRIES = ANY(?)` (DuckDB 数组)
- `lastClose BETWEEN ? AND ?` — 任一为空跳过
- `is_st` LEFT JOIN 后可能是 null，统一当作"不限"

**Step 1**: 实现 `ScreenFilter`/`SortSpec`/`ScreenRow` 类型（导出）

**Step 2**: 实现 `searchStocks` 方法（SQL builder + 绑定参数）

**Step 3**: 在 `dataService` singleton 暴露

**Step 4**: 验证
```bash
cd platform && npm run tsc
# Smoke via inline node script (manual)
node -e "
const { dataService } = require('./.next/server/chunks/data-service.js');  // HMR 时不能用，验证靠 API
" 2>&1 | head
```
预期 tsc exit 0。

---

### Task 2: API routes

**Files:**
- Create: `platform/src/app/api/screener/run/route.ts`
- Create: `platform/src/app/api/screener/facets/route.ts`

**`POST /api/screener/run`**: 入参 `{ filter, sort, page=1, pageSize=20 }` → `{ total, items }`，调 `dataService.searchStocks(...)`，鉴权 `requirePermission("screener:run")`。

**`GET /api/screener/facets`** → `{ industries: string[], markets: ["SH","SZ","BJ"] }`，distinct 行业来自 stock_list 全部，鉴权同上。

**Step 1**: 创建 `run/route.ts`，实现 POST 处理 + 类型校验
**Step 2**: 创建 `facets/route.ts`，实现 GET 处理
**Step 3**: tsc + curl smoke
```bash
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/screener/run \
  -H "Content-Type: application/json" \
  -d '{"filter":{"market":"SH","status":"在市"},"sort":{"field":"code","dir":"ASC"},"page":1,"pageSize":20}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：total: 1699 (SH + 在市), items.length=20, STATUS=200
```
```bash
curl -s -b /tmp/c.txt http://localhost:9001/api/screener/facets -w "\nSTATUS=%{http_code}\n"
# 预期：industries 列表 + markets, STATUS=200
```

---

### Task 3: 前端表单（筛选条件）

**Files:**
- Create: `platform/src/app/(dashboard)/screener/page.tsx` (Server)
- Create: `platform/src/app/(dashboard)/screener/ScreenerPage.tsx` (Client — 表单 + 结果区两栏布局)

**布局**：antd `Layout` 或 `Row/Col`，左 Col span=8 Form，右 Col span=16 Table。

**表单字段**（按 spec 表格）：
- **静态维度**（Card 1）：
  - market: `Radio.Group` [不限, SH, SZ, BJ]
  - industries: `Select` multi-select (mode="multiple")
  - status: `Select` 单选
  - nameSearch: `Input.Search`
  - isSt: `Radio.Group` [不限, 正常股, ST]
- **行情快照**（Card 2）：
  - lastClose: range [min, max]
  - lastPe: range
  - lastPb: range
  - lastTurn: range
- **技术指标**（Card 3）：
  - avgVolumeN: range（注释："20 日均量（手）"）
  - changePctN: range（注释："20 日涨跌（%）"）
  - excludeLimit: `Switch`

**底部操作栏**：[查询] [重置] [保存预设] [加载预设 ▼]

range 用两个 `InputNumber` 横排（带 " - " 分隔）。

**Step 1**: Server `page.tsx`（鉴权 + 渲染 `<ScreenerPage />`）

**Step 2**: Client `ScreenerPage.tsx`（表单部分，table 用占位）

**Step 3**: 初始化时 fetch `/api/screener/facets` 填充 industries 下拉

**Step 4**: 验证 tsc + `/screener` 渲染表单

---

### Task 4: 前端表格（结果 + 排序 + 分页）

**Files:**
- Modify: `platform/src/app/(dashboard)/screener/ScreenerPage.tsx`

**Step 1**: 加 Table 区域，列：代码、名称、市场、行业、最新收盘、最新 PE、最新 PB、最新换手率(%)、20 日均量、20 日涨跌(%)、ST。

**Step 2**: 表头点击切排序（更新 state.sort，重新 fetch）

**Step 3**: 分页（antd `pagination`，pageSize 选项 20/50/100）

**Step 4**: 默认 filter = `{ status: "在市" }`，sort = `{ field: "code", dir: "ASC" }`，page=1，pageSize=20

**Step 5**: 验证 curl `/api/screener/run` 默认 → 1699 条（SH/SZ/BJ 之和在市总数），page=1 返回 20 条

---

### Task 5: URL 同步 + localStorage 预设

**Files:**
- Modify: `platform/src/app/(dashboard)/screener/ScreenerPage.tsx`

**URL 同步**：
- filter / sort / page → `useSearchParams` + `router.replace` 更新 URL（不 push history）
- 初始挂载时从 URL 读 filter / sort 还原

**localStorage 预设**：
- key: `stock_screener_presets`
- 结构: `Array<{ name: string; filter: ScreenFilter; sort: SortSpec; createdAt: string }>`
- "保存预设" 按钮 → `Modal` 输入名字 → push 到数组 → 写 localStorage（> 10 提示）
- "加载预设" 下拉 → 选择 → 应用到 filter + sort → 触发查询

**Step 1**: URL 同步（mount 时读，写时用 `router.replace`）

**Step 2**: localStorage 读/写 helpers（`loadPresets`, `savePreset`, `deletePreset`）

**Step 3**: 保存/加载 UI

**Step 4**: 验证 — 复制 URL 新窗口打开 → 状态一致；保存预设 → 刷新页面 → 加载可用

---

### Task 6: E2E 验证

**Files:**
- Modify: 视需要（修复发现的问题）

**Step 1**: `npm run tsc` exit 0

**Step 2**: 全 curl 矩阵（matrix 见下方）
```bash
# 1. 默认：market 不限, status=在市 → 期望 total ≈ 4500+
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/screener/run \
  -H "Content-Type: application/json" \
  -d '{"filter":{"status":"在市"},"sort":{"field":"code","dir":"ASC"},"page":1,"pageSize":20}' \
  | python -c "import sys,json; d=json.loads(sys.stdin.read()); print('total:',d['total'],'items:',len(d['items']))"

# 2. SH + 在市 → 1699
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/screener/run \
  -H "Content-Type: application/json" \
  -d '{"filter":{"market":"SH","status":"在市"},"sort":{"field":"code","dir":"ASC"},"page":1,"pageSize":20}' \
  | python -c "import sys,json; d=json.loads(sys.stdin.read()); print('total:',d['total'])"

# 3. PE 0-20 → ~200
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/screener/run \
  -H "Content-Type: application/json" \
  -d '{"filter":{"status":"在市","lastPe":[0,20]},"sort":{"field":"last_pe","dir":"ASC"},"page":1,"pageSize":50}' \
  | python -c "import sys,json; d=json.loads(sys.stdin.read()); print('PE<=20 count:',d['total'])"

# 4. 名称搜索 "银行"
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/screener/run \
  -H "Content-Type: application/json" \
  -d '{"filter":{"status":"在市","nameSearch":"银行"},"sort":{"field":"code","dir":"ASC"},"page":1,"pageSize":50}' \
  | python -c "import sys,json; d=json.loads(sys.stdin.read()); print('银行 banks:',d['total'])"

# 5. 排序 last_pe ASC，验证返回 items[0].last_pe < items[-1].last_pe（近似）
curl ... (同上)

# 6. 无 cookie
curl -s -o /dev/null -w "STATUS=%{http_code}\n" -X POST http://localhost:9001/api/screener/run \
  -H "Content-Type: application/json" -d '{"filter":{},"sort":{"field":"code","dir":"ASC"},"page":1,"pageSize":20}'
# 预期：401
```

**Step 3**: 浏览器清单（手工或 curl 模拟）：
- `/screener` → 表单 + 表格渲染
- 选 SH + 在市 → 表格更新，URL 有 `?market=SH&status=...`
- 点 PE 表头切排序 → URL `?sort=last_pe&dir=ASC`
- 输入 PE 范围 [0, 20] → 表格更新
- 保存预设 "低 PE" → 刷新页面 → 加载下拉里能看到
- 复制 URL 新窗口打开 → 状态一致

**Step 4**: Final commit（视需要）

---

## Self-Review

**1. Spec 覆盖检查：**

| Spec 章节 | 对应 Task |
|---|---|
| 筛选字段 11 个 | T1 (filter type) + T3 (form) |
| SQL 生成 | T1 (searchStocks) |
| API 2 个 | T2 |
| 前端 form | T3 |
| 前端 table | T4 |
| URL 同步 | T5 |
| localStorage 预设 | T5 |
| E2E | T6 |

**2. 占位符扫描：** 无 TBD/TODO。

**3. 类型一致性：**
- `ScreenFilter` / `SortSpec` / `ScreenRow` 在 T1 定义，T2/T3/T4/T5 全部引用
- `dataService.searchStocks` 单例导出名一致
- `requirePermission("screener:run")` 已存在
- antd Card/Form/Select/InputNumber/Table 在 T3/T4 使用

**4. 风险：**
- DuckDB 大查询（1500 万行聚合）首次可能 1-2s；接受
- `data/daily/*.parquet` 路径通配符 Windows 下用 forward slash
- `change_pct_20d` 在 20 日窗口内股票数量 < 20 时返回 null