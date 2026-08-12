# Phase 8: 实时行情 设计规格

## 目标

在 `/realtime` 页面提供基于自选股的实时行情推送。前端通过 WebSocket 与服务器保持长连接；服务器通过 akshare Python 守护进程在 A 股交易时段每 3s 拉一次行情，过滤后推送给订阅客户端。

## 范围

**包含：**
- 独立 Node WebSocket 服务（port 9002），auth 鉴权 `realtime:read`
- Python 守护进程（port 8765）持有 akshare 热实例，按订阅集合轮询
- 用户自选股持久化（DB 新增 `UserWatchlist` 表）
- 默认列表从 `data/daily/*.parquet` 最近一天成交额 Top 30 生成
- 行情数据字段：`code, name, price, open, high, low, prev_close, volume, amount, timestamp` + 计算字段 `change, change_pct`
- A 股配色（**红涨绿跌**：涨用 `#cf1322` 红，跌用 `#389e0d` 绿，与 Phase 5 选股器一致）
- 交易时段感知（非交易时段显示提示，不轮询）
- 自选股 CRUD + 搜索添加 + 移除
- WS 自动重连（指数退避）

**不包含：**
- 1 分钟 / 5 分钟 K 线实时绘制（用日线数据即可，本 phase 不做）
- 历史 tick 数据存储（仅在内存）
- 条件预警 / 通知 / 邮件 / Webhook
- 多市场（港股 / 美股 / 加密货币）
- 用户管理 RBAC（Phase 10 单独做；本 phase 仅依赖 `realtime:read` 权限判定）

## 系统架构

```
┌─────────────────────────────────────────────────────────┐
│  Browser  /realtime                                     │
│   - React + antd Table                                 │
│   - WS client (ws://localhost:9002)                    │
└────────────────┬────────────────────────────────────────┘
                 │ subscribe / unsubscribe / quote updates
                 ▼
┌─────────────────────────────────────────────────────────┐
│  Node WS Service (platform/realtime-server/, :9002)     │
│   - auth via cookie (next-auth session)                │
│   - 维护每用户订阅集合                                   │
│   - 转发订阅变化到 Python daemon                         │
│   - 接收 Python 推送，转发给相关 client                  │
│   - REST: /snapshot (latest) / /watchlist (DB CRUD)    │
└────┬──────────────────────────────────┬─────────────────┘
     │ WS protocol                      │ Prisma
     ▼                                  ▼
┌──────────────────────┐         ┌──────────────────┐
│  Python daemon       │         │  MySQL           │
│  (scripts/realtime_  │         │  UserWatchlist   │
│   daemon.py, :8765)  │         │  (userId, code)  │
│   - akshare hot      │         └──────────────────┘
│   - poll union of    │
│     subscriptions    │
│   - trading-hours    │
│     aware            │
└──────────────────────┘
```

三个独立进程：
1. **Next.js dev server** (:9001) — 现有，不变
2. **Node WS service** (:9002) — 新增，TypeScript，与 Next.js 共享 `@/lib/auth` 鉴权 cookie
3. **Python daemon** (:8765) — 新增，akshare 热实例，3s 轮询

## 数据模型

### Prisma 新增

```prisma
model UserWatchlist {
  id        Int      @id @default(autoincrement())
  userId    Int
  code      String   // e.g. "600000" (no exchange prefix)
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, code])
  @@index([userId])
}
```

无单独 `User` 模型新增 — 复用 Phase 1 的现有 User。

### 行情数据结构（JSON）

服务端 ↔ Python daemon ↔ 浏览器 共用同一 schema：

```typescript
interface Quote {
  code: string;        // "600000"
  name: string;        // "浦发银行"
  price: number;       // 最新价（元）
  open: number;        // 今日开盘价
  high: number;        // 今日最高
  low: number;         // 今日最低
  prev_close: number;  // 昨收
  volume: number;      // 累计成交量（股）
  amount: number;      // 累计成交额（元）
  timestamp: number;   // 服务端收到 Python 推送的时间（ms epoch）
}

interface QuoteUpdate {
  type: "update";
  quotes: Record<string, Quote>;
}

interface QuoteSnapshot {
  type: "snapshot";
  quotes: Record<string, Quote>;
}

interface StatusMessage {
  type: "status";
  trading: boolean;
  serverTime: string;  // ISO 8601
  reason?: string;     // "非交易时段" 等
}

interface ErrorMessage {
  type: "error";
  message: string;
}
```

`change = price - prev_close`, `change_pct = change / prev_close * 100` 由客户端计算（避免 Python 与 Node 双重逻辑）。

## WS 协议

**客户端 → 服务端：**
```json
{ "action": "subscribe", "codes": ["600000", "000001"] }
{ "action": "unsubscribe", "codes": ["600000"] }
```

**服务端 → 客户端：** 上面的 `QuoteSnapshot`, `QuoteUpdate`, `StatusMessage`, `ErrorMessage`。

### 生命周期

1. 浏览器发起 WS 升级 → Node WS service 验 cookie（`realtime:read` 权限）→ 401 close 否则升级成功
2. 服务端立即推 `snapshot`（含订阅表 + 上次 Python 推送缓存）
3. 服务端推 `status` 告知交易 / 非交易
4. 浏览器发 `subscribe` / `unsubscribe`
5. 每 3s（交易时段）：Python → Node → Browser `update`
6. 浏览器断开：服务端清理该用户的订阅引用

**Node WS service ↔ Python daemon** 用同样的协议：
- Node 收 `subscribe` → 转 `{action: "set_subscriptions", codes: [...]}` 给 Python（Python 维护一个全局 set，简单）
- 实际 Python 收到的是 `{action: "add", codes: [...]}` / `{action: "remove", codes: [...]}` 增量更新（避免每次都传全量）
- Python 推送 `{type: "update", quotes: {...}}` 给 Node
- Node 转发给订阅了该 code 的所有 client

## 交易时段

`isTradingTime()` helper（Node + Python 各一份，互不通信）：

```typescript
function isTradingTime(now: Date = new Date()): boolean {
  // Asia/Shanghai timezone
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    hour12: false,
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
  });
  const parts = formatter.formatToParts(now);
  const weekday = parts.find(p => p.type === "weekday")?.value;
  const hour = Number(parts.find(p => p.type === "hour")?.value);
  const minute = Number(parts.find(p => p.type === "minute")?.value);
  
  // Mon-Fri only
  if (!["Mon", "Tue", "Wed", "Thu", "Fri"].includes(weekday)) return false;
  
  // 9:30-11:30 / 13:00-15:00
  const t = hour * 60 + minute;
  return (t >= 9 * 60 + 30 && t <= 11 * 60 + 30) ||
         (t >= 13 * 60 && t <= 15 * 60);
}
```

Python 版本同样逻辑（用 `datetime.now(ZoneInfo("Asia/Shanghai"))`）。

非交易时段：
- Node WS service 收到 `subscribe` 时仍记录，但**不**向 Python 转发
- Python daemon 完全不轮询（仍保持连接，但不主动 push）
- 服务端主动推 `status { trading: false, reason: "非交易时段" }`
- 浏览器显示「非交易时段，最近价 = 昨收」灰色提示

节假日**不**识别。Phase 8 不维护节假日表 — 非交易日 akshare 拉到昨收，UI 标「非交易日」即可。

## REST API

### `GET /api/realtime/watchlist`
返回当前用户自选股 codes。
```json
{ "codes": ["600000", "000001", ...] }
```
鉴权 `realtime:read`。

### `POST /api/realtime/watchlist`
Body: `{ code: "600000" }`
幂等 — 已存在返回 200，DB 不重复插入。
返回 `{ codes: [...] }`（更新后的完整列表）。
上限 200 只（`MAX_WATCHLIST_SIZE = 200` 常量定义在 `@/lib/realtime-constants.ts`）。

### `DELETE /api/realtime/watchlist/:code`
删一条。返回 `{ codes: [...] }`。

### `GET /api/realtime/snapshot?codes=600000,000001`
一次性快照（WS 不可用时 fallback，或页面 mount 时立即填表用）。
返回 `{ quotes: Record<string, Quote> }`。

### `GET /api/realtime/default-list`
返回 Top 30 by 成交额列表（从 `data/daily/*.parquet` 最近一天算）。
返回 `{ codes: ["600519", "601318", ...] }`。
进程内缓存 5 分钟（key = `"default-list"`；防止每个 client mount 都跑 DuckDB 聚合；进程重启即失效，可接受）。

## 前端

### `/realtime/page.tsx` (Server Component)
- `getCurrentUser()` → 鉴权
- 渲染 `<RealtimePage />`

### `/realtime/RealtimePage.tsx` (Client)
- mount 时：
  - `GET /api/realtime/watchlist` → 拿持久化 codes
  - `GET /api/realtime/snapshot?codes=...` → 立即填表（避免空白）
  - 建立 WS
- WS 状态：`connecting | open | reconnecting`
- 表格列：代码 / 名称 / 最新价 / 涨跌 / 涨跌幅 / 成交量 / 成交额 / 时间戳 / 操作
- 涨绿跌红 — 严格遵循 A 股惯例：红 `#cf1322` 涨 / 绿 `#389e0d` 跌（与 Phase 5 `fmtPct` 一致）
- 添加股票：搜索框（用现有 `/api/stocks/search`），点 + 加入
- 移除：行尾 × 按钮
- 交易时段提示横幅

### WS 客户端自动重连
- 指数退避：1s, 2s, 4s, 8s, max 30s
- 重连成功后重新发 `subscribe`

## 数据流（happy path）

1. 用户登录 → 进入 `/realtime`
2. Server Component 鉴权 + 渲染 `<RealtimePage />`
3. Client 组件 mount：
   - `GET /api/realtime/watchlist` → 拿持久化自选股 codes
   - `GET /api/realtime/snapshot?codes=...` → 拿一次性快照填表
   - 建立 WS 到 `ws://localhost:9002`
4. WS 连接：
   - 服务端验 cookie → 401 close
   - 服务端发 `snapshot` 事件（基于 Python 上次 poll 缓存）
   - 前端收到后立即渲染
5. 每 3s（交易时段）：
   - Python daemon poll akshare → 发 `quotes` 给 Node WS service
   - Node 转发给所有订阅了相关 code 的 client
6. 用户点「+ 添加股票」：
   - 搜索（GET `/api/stocks/search?q=...`）
   - 选 code → POST `/api/realtime/watchlist` → DB 持久化 + 本地状态更新
   - 发送 `subscribe` 给 WS

## 错误处理

| 失败点 | 处理 |
|---|---|
| Python daemon 连不上 | Node WS service 启动时延迟 5s 重试；运行中断连则每 10s 重连 |
| akshare 抛错 | Python 内部重试 3 次；最终失败则不发 `update` 给该 code，但保持 daemon 运行 |
| WS 断连（前端） | 浏览器自动重连，指数退避（1s, 2s, 4s, 8s, max 30s） |
| 自选股数 > 200 | POST `/api/realtime/watchlist` 返 400 |
| Cookie 过期 | WS 立即断开，前端跳 `/login` |
| akshare 返回 code 不在订阅集合 | Python 丢弃（不应发生，但防御性检查）|

## 启动脚本

dev 模式启动所有 3 个进程：

```bash
# platform/package.json 新增 scripts:
"dev:all": "concurrently \"npm run dev\" \"npm run realtime\" \"python scripts/realtime_daemon.py\""
"realtime": "tsx realtime-server/src/server.ts"
```

生产部署：3 个独立 systemd / pm2 / Docker 进程（Phase 8 不写部署脚本，只提供 dev 启动）。

## 文件清单

| 文件 | 行数估算 | 状态 |
|---|---|---|
| `platform/prisma/schema.prisma` | +5 | Modify |
| `platform/prisma/migrations/...` | auto | Generated |
| `scripts/realtime_daemon.py` | ~200 | Create |
| `platform/realtime-server/package.json` | ~20 | Create |
| `platform/realtime-server/src/server.ts` | ~80 | Create |
| `platform/realtime-server/src/auth.ts` | ~50 | Create |
| `platform/realtime-server/src/subscription-manager.ts` | ~120 | Create |
| `platform/realtime-server/src/python-bridge.ts` | ~100 | Create |
| `platform/realtime-server/src/types.ts` | ~50 | Create |
| `platform/src/app/api/realtime/watchlist/route.ts` | ~80 | Create |
| `platform/src/app/api/realtime/snapshot/route.ts` | ~50 | Create |
| `platform/src/app/api/realtime/default-list/route.ts` | ~80 | Create |
| `platform/src/app/(dashboard)/realtime/page.tsx` | ~15 | Create |
| `platform/src/app/(dashboard)/realtime/RealtimePage.tsx` | ~250 | Create |
| `platform/src/components/RealtimeQuoteRow.tsx` | ~80 | Create |
| `platform/src/lib/is-trading-time.ts` | ~30 | Create (Node + Python 共享) |

总计 ~1250 行。

## 依赖

- Node WS service：`ws` (npm)
- Python daemon：`websockets`, `akshare`
- 不需要新前端依赖

## 验证

| 测试 | 验证 |
|---|---|
| Python daemon 单元 | `get_quotes(["600000"])` 返回正确字段（mock akshare） |
| Python trading hours | 14:00 mock → 推送；12:00 mock → 静默 |
| Node WS auth | 无 cookie → 401 close code |
| 订阅广播 | client A 订阅 600000，client B 已订阅 → 都收到 update |
| 自选股持久化 | 添加 → 刷新 → 仍存在 |
| 前端 smoke | 打开 `/realtime` → 表格出现 ≥ 1 行；非交易时段显示提示 |
| WS 重连 | 杀掉 Node WS service → 前端显示 reconnecting → 重启后自动恢复 |
| akshare fallback | Python 内部 mock akshare 抛错 3 次 → 该 code update 缺失但不 crash |

## 风险

| 风险 | 对策 |
|---|---|
| akshare 接口挂掉 | Python 内部 try/except + 重试，daemon 不死 |
| akshare 单次最多返回 ~50 只 | 限制单次 poll ≤ 50 codes，> 50 分批 |
| Node WS service HMR 问题 | 不放 Next.js 项目内，放 `platform/realtime-server/` 独立目录 |
| akshare 节假日返回昨收 | UI 标「非交易日」 |
| WS 反向代理（Nginx） | Phase 8 不部署，仅 dev 用 |
| Python 进程崩溃 | Node 每 10s 重连；WS 客户端不受影响（snapshot 缓存仍可用） |

## 任务估算

8 个任务：

1. **T1**: Prisma schema 新增 `UserWatchlist` + 迁移
2. **T2**: Python daemon 骨架（WS server + akshare 热实例 + 轮询）
3. **T3**: Python trading-hours 控制 + JSON schema
4. **T4**: Node WS service skeleton + cookie auth
5. **T5**: Subscription manager + Python bridge
6. **T6**: REST routes (`/watchlist`, `/snapshot`, `/default-list`)
7. **T7**: `/realtime` 页面 + 表格组件 + WS 客户端
8. **T8**: dev 启动脚本 + E2E

每任务约 100-200 行代码。