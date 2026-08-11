# Phase 5: 选股器 设计规格

## 目标

让用户通过表单组合筛选条件，从 4929 只 A 股中筛选出符合条件的子集。结果表格显示每只股票的代码、名称、最新行情、估值指标，可排序、分页。

## 范围

**包含：**
- 多字段组合筛选（基本面 + 技术面 + 静态维度）
- 结果列表（分页 + 排序）
- 筛选条件实时反映在 URL（可分享）
- 排序字段可点击表头切换升降序
- 保存筛选条件到 localStorage（命名预设）

**不包含（后续 phase 留口）：**
- 自定义 SQL 编辑器
- 多条件组合（AND/OR 切换 — 全部默认 AND）
- 跨股票相关性筛选
- 导出 CSV/Excel（Phase 10 报告导出时一并做）
- 因子 IC 评分（Phase 7）

## 数据源

- `data/stock_list.parquet` (4929 rows) — `code, name, market, full_name, industry, list_date, status`
- `data/daily/*.parquet` — `date, code, open, high, low, close, volume, amount, turn, peTTM, pbMRQ, psTTM, pcfNcfTTM, isST`

每天增量更新，最新一行包含当天最新估值。

## 筛选字段

按使用频率排序，最常用的放最前面：

| 字段 | 类型 | 默认 | 来源 |
|---|---|---|---|
| `market` | enum [SH, SZ, BJ] | 不限 | stock_list |
| `industry` | multi-select | 不限 | stock_list（distinct 值） |
| `status` | enum [在市, 退市, *] | 在市 | stock_list |
| `lastClose` | range [min, max] | 不限 | daily 最新一行 close |
| `lastPe` | range [min, max] | 不限 | daily 最新一行 peTTM（PE < 0 或 > 1000 排除） |
| `lastPb` | range [min, max] | 不限 | daily 最新一行 pbMRQ |
| `lastTurn` | range [min, max] | 不限 | daily 最新一行 turn (%) |
| `isST` | bool | 不限 | daily 最新一行 isST（0/1） |
| `avgVolumeN` | range [min, max], N=20 | 不限 | daily 过去 20 个交易日 volume 均值 |
| `changePctN` | range [min, max], N=20 | 不限 | daily 过去 20 日涨跌幅（last_close / 20d_ago_close - 1） |
| `excludeLimit` | bool | true | 过滤一字板涨跌停（首日上市等） |
| `nameSearch` | string | "" | stock_list name 模糊匹配 |

UI 形态：左侧 Form（折叠面板分组），右侧 Table（结果）。表单字段分两组：
- **静态维度**：market, industry, status, nameSearch, isST
- **行情快照**：lastClose, lastPe, lastPb, lastTurn
- **技术指标**：avgVolumeN, changePctN, excludeLimit

每个 range 字段是 `[min, max]` 双 number input；空值表示不限。

## SQL 生成策略

DuckDB 单查询完成。逻辑：

```sql
WITH latest AS (
  SELECT code,
    FIRST(close ORDER BY date DESC) AS last_close,
    FIRST(peTTM ORDER BY date DESC) AS last_pe,
    FIRST(pbMRQ ORDER BY date DESC) AS last_pb,
    FIRST(turn ORDER BY date DESC) AS last_turn,
    FIRST(isST ORDER BY date DESC) AS last_st,
    FIRST(volume ORDER BY date DESC) AS last_volume
  FROM read_parquet('data/daily/*.parquet')
  GROUP BY code
),
window_20d AS (
  SELECT code,
    AVG(volume) AS avg_volume,
    FIRST(close ORDER BY date DESC) / FIRST(close ORDER BY date ASC) - 1 AS change_pct_20d
  FROM read_parquet('data/daily/*.parquet')
  WHERE date >= (SELECT MAX(date) FROM read_parquet('data/daily/*.parquet')) - INTERVAL '20 days'
  GROUP BY code
)
SELECT
  s.code, s.name, s.market, s.industry,
  l.last_close, l.last_pe, l.last_pb, l.last_turn,
  w.avg_volume, w.change_pct_20d,
  l.last_st AS is_st
FROM read_parquet('data/stock_list.parquet') s
LEFT JOIN latest l ON REPLACE(s.code, '.', '') = REPLACE(l.code, '.', '')
LEFT JOIN window_20d w ON REPLACE(s.code, '.', '') = REPLACE(w.code, '.', '')
WHERE 1=1
  [AND s.market = ?]
  [AND s.industry IN (...)]
  [AND s.status = ?]
  [AND l.last_close BETWEEN ? AND ?]
  [AND l.last_pe BETWEEN ? AND ?]
  [AND l.last_pb BETWEEN ? AND ?]
  [AND l.last_turn BETWEEN ? AND ?]
  [AND l.last_st = ?]
  [AND w.avg_volume BETWEEN ? AND ?]
  [AND w.change_pct_20d BETWEEN ? AND ?]
  [AND s.name LIKE ?]
ORDER BY {sort_field} {ASC|DESC}
LIMIT ? OFFSET ?
```

**为什么不用一个窗口函数**：`change_pct_20d` 需要首尾两个值，DuckDB 没有简单的 `FIRST/LAST ORDER BY ASC|DESC` 在同一行；分两个 CTE 更清晰。

**LEFT JOIN + REPLACE 的原因**：stock_list 是 `600000`，daily 是 `sh.600000`，需要把 `.` 替换掉对齐。

**性能**：daily 现在 ~6445 行 × 2370 stocks ≈ 1500 万行；DuckDB 内存里聚合 < 1 秒，可接受。

## API

`POST /api/screener/run` body `{ filter: ScreenFilter, sort: { field, dir }, page, pageSize }` → `{ total, items: ScreenRow[] }`

`GET /api/screener/facets` → `{ industries: string[], markets: ["SH","SZ","BJ"] }`（distinct 行业列表，前端下拉用）

`requirePermission("screener:run")` 已存在于 seed。

## 前端

`/screener` 页面（Server Component 鉴权 + Client 组件）：

- **ScreenerPage.tsx**（Client）：
  - 左侧 Form（折叠面板）
  - 右侧 Table
  - 顶部 "保存预设" / "加载预设" 下拉（localStorage）
  - 当前 URL 反映 filter + sort（可分享）
  - 点击表头切换排序，触发重新查询

**列**：代码、名称、市场、行业、最新收盘、最新 PE、最新 PB、最新换手率(%)、20日均量、20日涨跌(%)、ST。

**分页**：默认 20 条/页，可选 50/100。

## 排序字段

| 字段 | 含义 |
|---|---|
| `code` | 股票代码 |
| `last_close` | 最新收盘 |
| `last_pe` | 最新 PE |
| `last_pb` | 最新 PB |
| `last_turn` | 最新换手率 |
| `avg_volume` | 20 日均量 |
| `change_pct_20d` | 20 日涨跌 |

默认按 `code` 升序。

## 预设保存

localStorage key：`stock_screener_presets`，结构：
```json
[
  { "name": "低 PE 大盘", "filter": {...}, "createdAt": "..." }
]
```
命名预设；超过 10 个提示用户删除旧预设。

## 验证

1. `npm run tsc` exit 0
2. 默认（无 filter，market=SH, status=在市）→ 1699 条
3. `lastPe` 范围 [0, 20] → ~200 条 A 股
4. `changePctN` 范围 [-5, 5] → 当日涨跌幅在 ±5% 内的股票
5. 排序 last_pe ASC → 低 PE 在前
6. URL 复制粘贴 → 还原 filter

## 风险

- DuckDB 大查询（1500 万行聚合）首次可能慢；后续可加缓存，但 Phase 5 不做。
- `data/daily/*.parquet` 路径通配符在 Windows 下有效（DuckDB 用 forward slash），验证过。
- 前端 RangeInput 用 antd `InputNumber`，min/max 任一为空表示不限（前端构造 SQL 时跳过该条件）。

## 任务估算

6 任务：
1. **T1**: 后端 SQL builder + DataService 方法 `searchStocks(filter, sort, page)` 
2. **T2**: `/api/screener/run` + `/api/screener/facets`
3. **T3**: 前端 form（静态 + 行情 + 技术三组）
4. **T4**: 前端 table（列、排序、分页）
5. **T5**: URL 同步 + localStorage 预设
6. **T6**: E2E 验证 + 修复

每任务 1-2 个 PR；总 ~300-400 行代码。