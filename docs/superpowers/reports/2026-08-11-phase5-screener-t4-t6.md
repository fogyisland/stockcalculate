# Phase 5 选股器 — T4/T5/T6 实施报告

**日期**: 2026-08-11
**Commit**: `9194695`
**范围**: Task 4（结果表格）、Task 5（URL 同步 + localStorage 预设）、Task 6（E2E 验证）
**计划**: `docs/superpowers/plans/2026-08-11-phase5-screener.md`

---

## 1. 交付内容

### Task 4 — 结果表格

`ScreenerPage.tsx` 中的 `<pre>{JSON.stringify(...)}</pre>` 占位替换为 antd `Table`：

- **11 列**：代码、名称、市场、行业、最新收盘、最新 PE、最新 PB、换手率(%)、20 日均量(股)、20 日涨跌(%)、ST
- **排序**：7 个可排序字段走服务端（`sorter: true` + 受控 `sortOrder`），第三次点击回落到默认 `code ASC`，保证翻页稳定
- **分页**：20/50/100，服务端分页
- **行点击**跳转 `/data/<code>`，与 `DataListPage` 行为一致
- **涨跌染色**：A 股惯例，红涨绿跌
- **竞态防护**：`reqId` 单调请求号，丢弃过期响应（DuckDB 聚合可能耗时 1s+，快速连点排序会乱序返回）

### Task 5 — URL 同步 + 预设

**URL 同步**：filter/sort/page/pageSize 编码进 query string，挂载时还原。

- 默认值不写入 URL，`/screener` 保持干净
- range 编码为 `min~max`（任一侧可空）；行业用重复参数 `ind=` 避免名称含分隔符时被切断
- 非法参数静默回落默认值——手改 URL 应降级成可用页面，而不是报错
- **偏离计划**：计划写的是 `router.replace`，实际用 `window.history.replaceState`。理由：`router.replace` 会对每次排序/翻页触发一次 RSC 往返，而这是纯客户端视图变化。两者都满足"URL 可分享"的意图，`replaceState` 无额外网络开销，且免去 `useSearchParams` 的 Suspense 约束。

**localStorage 预设**：

- key `stock_screener_presets`，上限 10 条，同名覆盖
- 保存（Modal 输入名称）/ 加载（Select）/ 删除（Popconfirm）
- 读取时逐条校验（`isPreset`），损坏或不可用的存储降级为"无预设"而非崩页
- localStorage 只在 `useEffect` 中访问，避免 SSR 阶段报错

### 计划外修正（T6 发现）

**1. `change_pct_20d` 单位错误 —— 已修**

SQL 算的是 0-1 比值（`last/first - 1`），但 spec、表单提示、列头都写的是百分比。后果有两处：

- 显示：+1.91% 的涨幅渲染成 `+0.02%`
- 筛选：用户输入 `5` 期望 5%，实际被当成 500% 阈值

修法：在 SQL 层 `* 100`，让筛选与显示共用 UI 声明的单位。已在 `ScreenFilter` 的类型注释中固化语义。

验证：平安银行 `0.0191` → `1.91`；`changePctN: [5, null]` 返回 2147 条，Top 值 149.6 / 125.28 / 114.52。

**2. `avg_volume` 单位标注错误 —— 已修标注**

日线 parquet 存的是**股**，表单原写"手"（差 100 倍）。平安银行 20 日均量 1.33 亿——是股数不是手数。改标注而非改数值，避免破坏已有筛选语义。

**3. `excludeLimit` 默认值 `true` → `false`**

对齐计划 T4 Step 4 的"默认 filter = `{ status: "在市" }`"，使首屏查询就是纯粹的在市全集。

---

## 2. 验证结果

### tsc

```
npm run tsc  →  exit 0
```

### API 矩阵（13 例全通过）

> 注：Git Bash 下 `curl -d '{"status":"在市"}'` 会把 UTF-8 中文转成乱码，导致所有中文条件返回 0 条。**这是测试工具问题，不是接口缺陷**——改用 Python `urllib` 发送 UTF-8 body 后全部正常。后续验证请勿用 Git Bash 直接传中文 JSON。

| # | 用例 | 结果 |
|---|---|---|
| 1 | 默认 `{status:在市}` | 200, total=4929, items=20 |
| 2 | SH + 在市 | 200, total=1699 ✅ 与计划预期一致 |
| 3 | PE 0-20 升序 | total=682, 单调递增 ✅, 全部落在 [0,20] ✅ |
| 4 | 名称含"银行" | total=38（平安银行/兰州银行/宁波银行/江阴银行…） |
| 5 | 收盘价 DESC | 单调递减 ✅, 最高 1309.22 |
| 6 | 无 cookie | **401** ✅ |
| 7 | 翻页 | p1[0]=000001, p2[0]=000030, 不重复 ✅, total 稳定 ✅ |
| 8 | 非法排序字段 | **400** `invalid sort field` ✅ |
| 9 | `isSt=1` | total=155 |
| 10 | `excludeLimit=true` | total=3276 |
| 11 | 行业 = J 金融业 | total=36 |
| 12 | `status=退市` | total=0（见下方"已知限制"）|
| 13 | 涨跌 ≥ 5% | total=2147（修正后）|

### 页面

| 检查 | 结果 |
|---|---|
| `GET /screener`（带 cookie） | 200, 699KB, 四个卡片标题齐全（静态维度/行情快照/技术指标/选股结果）+ 保存预设 |
| `GET /screener?market=SH&status=在市&lastPe=0~20&sort=last_pe&dir=ASC&pageSize=50` | 200（URL 还原路径可达） |
| `GET /screener`（无 cookie） | **307** 跳转登录 ✅ |
| `GET /api/screener/facets` | 200, 56 个行业, markets=[SH,SZ,BJ] |

### antd 服务端分页

核对 `antd/lib/table/InternalTable.js:245-251`：当 `dataSource.length < total` 且 `≤ pageSize` 时不做客户端切片，因此第 2 页的 20 条能正常渲染，不会被 `slice(20,40)` 切空。

---

## 3. 已知限制与后续项

1. **`stock_list` 目前只有"在市"记录**（在市 4929 = 全集 4929）。表单里的"退市/暂停上市"选项恒返回 0 条。选项保留，等采集端补齐状态字典后自然生效。

2. **20 日窗口用的是自然日，不是交易日** — `data-service.ts` 的 `WHERE date >= MAX(date) - INTERVAL '20 days'` 实际只覆盖约 14 个交易日。A 股语境下"20 日均量/20 日涨跌"通常指 20 个**交易日**。这会同时影响 `avg_volume` 和 `change_pct_20d` 的口径。
   **未修改**：这是口径决策而非明显 bug，超出 T4/T5 的批准范围，需确认后再动。建议改为按 `date` 倒序取每只股票最近 20 根 bar（`QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) <= 20`）。

3. **未做**（计划内明确排除）：CSV 导出（留给 Phase 10）、自定义 SQL 编辑器、AND/OR 切换。

4. **浏览器端手工项未执行**：预设保存后刷新、URL 复制到新窗口这两项依赖真实浏览器交互，本次只验证了服务端可达性与 tsc 类型正确性。逻辑上 `encodeState`/`decodeState` 为对称实现，但建议手工过一遍。

---

## 4. 变更文件

```
platform/src/app/(dashboard)/screener/ScreenerPage.tsx  | +565 -62
platform/src/lib/data-service.ts                        |   +6 -3
```

data/ 下的 parquet 变动为采集任务产生，与本次无关，未纳入提交。
