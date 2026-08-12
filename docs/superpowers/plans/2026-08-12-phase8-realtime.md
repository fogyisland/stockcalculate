# Phase 8: 实时行情 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现基于 akshare + WebSocket 的自选股实时行情推送，包含持久化自选股、交易时段感知、Node WS 桥接服务、Python akshare 守护进程、前端 `/realtime` 页面。

**Architecture:** 三进程架构：Next.js (:9001) + Node WS bridge (:9002) + Python daemon (:8765)。Node WS 共享 Prisma 验证 session cookie；Python daemon 持 akshare 热实例；前端用原生 `WebSocket` 客户端 + 指数退避重连。

**Tech Stack:** Next.js 15, Prisma + MySQL, ws (npm), websockets + akshare (Python), React 19 + antd 5, TypeScript strict.

## Global Constraints

- npm 而非 pnpm，所有安装用 `--legacy-peer-deps`
- Next.js 15：`await params` 异步签名、`runtime = "nodejs"` 用于所有 API
- antd 严禁在 Server Component 直接 import（必须走 Client 包装）
- Prisma 通过 `globalThis` HMR-safe singleton 模式
- API 路由鉴权统一 `requirePermission("realtime:read")`（已存在于 seed）
- TypeScript strict — 无 `any`
- Session cookie 名 `sp_session`，由 `src/lib/session.ts` 定义；Node WS service 直接读 `Cookie` header 后查 DB 校验
- 三进程端口：Next.js :9001、Node WS :9002、Python :8765
- 行情字段：A 股配色（红 `#cf1322` 涨 / 绿 `#389e0d` 跌，与 Phase 5 `fmtPct` 一致）
- `isTradingTime()` 仅认 Mon-Fri + 9:30-11:30 / 13:00-15:00 Asia/Shanghai，不维护节假日表
- 自选股上限 200（`MAX_WATCHLIST_SIZE = 200`）
- WS 协议 JSON：`{action: "subscribe"|"unsubscribe", codes: [...]}` ↔ `{type: "snapshot"|"update"|"status"|"error", ...}`
- Python 进程崩溃时 Node WS 每 10s 重连；WS 客户端 1s/2s/4s/8s/max30s 指数退避
- akshare 单次 `stock_zh_a_spot_em()` 拉全市场 ~5000 只再 filter（单次调用比逐只快），单次失败重试 3 次
- 不修改 stock_list.parquet、不修改 daily parquet、不修改任何 Phase 1-7 已交付文件
- **Phase 8 例外**：`platform/prisma/schema.prisma`（仅 T1 — 新增 `UserWatchlist` 表 + `User.watchlist` 反向关系）和必要的 migration 文件允许修改；其它 Phase 1-7 文件仍然不动
- Node WS service 是独立进程，可直接 `new PrismaClient()`（HMR singleton 模式仅适用 Next.js 进程）

---

### Task 1: Prisma UserWatchlist 表 + 迁移

**Files:**
- Modify: `platform/prisma/schema.prisma`
- Generate: `platform/prisma/migrations/<timestamp>_add_user_watchlist/migration.sql` (auto-generated)

**Interfaces:**
- Consumes: 现有 `User` 模型 (id, ...)
- Produces: `UserWatchlist { id, userId, code, createdAt }` 表 + Prisma client 类型

- [ ] **Step 1: 添加 UserWatchlist 模型 + User 反向关系**

修改 `platform/prisma/schema.prisma`，做两处编辑：

**（1）**在 `Session` 模型后追加新模型：

```prisma
model UserWatchlist {
  id        Int      @id @default(autoincrement())
  userId    Int
  code      String
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@unique([userId, code])
  @@index([userId])
}
```

**（2）**在现有 `User` 模型添加 `watchlist` 字段（schema 变更已显式在 Global Constraints 放开）：

```prisma
model User {
  // ... 现有字段保留 ...
  watchlist UserWatchlist[]
}
```

> 注意：先 Read schema.prisma 找到 User 模型的实际位置和现有字段排版，再精准插入。User 模型现有字段不能动。

- [ ] **Step 2: 生成并应用迁移**

```bash
cd platform && npx prisma migrate dev --name add_user_watchlist
```

预期输出：`Your database is now in sync with your schema.` + 一个新生成的 `migration.sql` 文件。

- [ ] **Step 3: 验证 Prisma client 重新生成**

```bash
cd platform && npx prisma generate
```

预期：`✔ Generated Prisma Client (v5.x.x)`

- [ ] **Step 4: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

预期：exit 0（无新增报错）。

- [ ] **Step 5: Commit**

```bash
git add platform/prisma/schema.prisma platform/prisma/migrations/
git commit -m "feat(realtime): add UserWatchlist Prisma model"
```

---

### Task 2: Python akshare 守护进程

**Files:**
- Create: `scripts/realtime_daemon.py`
- Create: `scripts/realtime_protocol.py` (JSON schema + helpers, 共享给未来单测)

**前置安装**：
```bash
pip install akshare websockets
```

如果项目用 venv，先 `source .venv/bin/activate`。

**Interfaces:**
- Consumes: 无
- Produces: WS server on `ws://localhost:8765`，接受以下消息：
  - `{action: "subscribe", codes: ["600000", ...]}` — 添加到全局订阅集合
  - `{action: "unsubscribe", codes: [...]}` — 从集合移除
  - 客户端连接时立即推 `{type: "snapshot", quotes: {code: Quote, ...}}`（基于上次 poll 缓存）
  - 每 3s（交易时段）轮询 akshare 后推 `{type: "update", quotes: {code: Quote, ...}}`（仅含订阅 code）
  - 任何时候推 `{type: "status", trading: bool, serverTime: ISO8601, reason?: str}`
  - 错误时推 `{type: "error", message: str}`

**Quote shape (Python dict):**
```python
{
  "code": "600000",          # str, 6-digit
  "name": "浦发银行",          # str
  "price": 10.5,             # float, 最新价
  "open": 10.4,              # float, 今日开盘
  "high": 10.7,              # float, 今日最高
  "low": 10.3,               # float, 今日最低
  "prev_close": 10.45,       # float, 昨收
  "volume": 12345678,        # int, 累计成交量（股）
  "amount": 129876543.0,     # float, 累计成交额（元）
  "timestamp": 1734567890123 # int, 服务端收到推送的时间 ms
}
```

- [ ] **Step 1: 创建 `scripts/realtime_protocol.py`**

定义共享常量 + dataclass + JSON encode/decode helpers：

```python
"""Shared protocol constants for realtime daemon.

Single source of truth for the WS message schema used between Python daemon
and Node WS bridge (and ultimately browser clients).
"""
from __future__ import annotations

WS_HOST = "0.0.0.0"
WS_PORT = 8765

POLL_INTERVAL_SECONDS = 3.0

# akshare spot DataFrame columns we read (mapped to Quote fields)
AKSHARE_COL_MAP = {
    "代码": "code",
    "名称": "name",
    "最新价": "price",
    "开盘": "open",
    "最高": "high",
    "最低": "low",
    "昨收": "prev_close",
    "成交量": "volume",
    "成交额": "amount",
}


def quote_to_dict(row: dict, timestamp_ms: int) -> dict:
    """Convert a single akshare row dict to the wire-format Quote."""
    return {
        "code": str(row["code"]),
        "name": str(row["name"]),
        "price": float(row["price"]),
        "open": float(row["open"]),
        "high": float(row["high"]),
        "low": float(row["low"]),
        "prev_close": float(row["prev_close"]),
        "volume": int(row["volume"]),
        "amount": float(row["amount"]),
        "timestamp": timestamp_ms,
    }
```

- [ ] **Step 2: 实现 trading-hours helper**

在 `scripts/realtime_protocol.py` 末尾追加：

```python
from datetime import datetime
from zoneinfo import ZoneInfo

SHANGHAI = ZoneInfo("Asia/Shanghai")

def is_trading_time(now: datetime | None = None) -> bool:
    """True if `now` (default: current Shanghai time) is in A-share trading hours.

    Mon-Fri 9:30-11:30 / 13:00-15:00. Holidays not recognized — non-trading
    days just yield prev_close quotes from akshare, which the UI flags.
    """
    if now is None:
        now = datetime.now(SHANGHAI)
    elif now.tzinfo is None:
        now = now.replace(tzinfo=SHANGHAI)
    else:
        now = now.astimezone(SHANGHAI)

    weekday = now.weekday()  # Mon=0, ..., Sun=6
    if weekday >= 5:
        return False

    minutes = now.hour * 60 + now.minute
    morning = 9 * 60 + 30 <= minutes <= 11 * 60 + 30
    afternoon = 13 * 60 <= minutes <= 15 * 60
    return morning or afternoon


def now_shanghai_ms() -> int:
    """Current Shanghai time as ms epoch — what we stamp on every quote."""
    return int(datetime.now(SHANGHAI).timestamp() * 1000)
```

- [ ] **Step 3: 实现 daemon 主循环**

创建 `scripts/realtime_daemon.py`：

```python
#!/usr/bin/env python3
"""akshare-backed realtime quote daemon.

Listens on ws://localhost:8765. Holds an akshare hot instance. Every 3s during
A-share trading hours, polls stock_zh_a_spot_em() and pushes updates for any
codes that some client has subscribed to.

Schema is defined in realtime_protocol. WS messages are JSON; one message
per direction at a time.

Run: python scripts/realtime_daemon.py
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from typing import Any

import akshare as ak
import pandas as pd
import websockets
from websockets.asyncio.server import serve, ServerConnection

from realtime_protocol import (
    AKSHARE_COL_MAP,
    POLL_INTERVAL_SECONDS,
    WS_HOST,
    WS_PORT,
    is_trading_time,
    now_shanghai_ms,
    quote_to_dict,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(message)s",
)
log = logging.getLogger("realtime-daemon")


class QuoteDaemon:
    """Maintains a global subscription set and a last-snapshot cache.

    Thread model: single asyncio loop. akshare calls are blocking, so we run
    them in a thread executor to keep the WS handler responsive.
    """

    def __init__(self) -> None:
        self.subscriptions: set[str] = set()
        self.clients: set[ServerConnection] = set()
        self.last_snapshot: dict[str, dict] = {}
        self._poll_lock = asyncio.Lock()

    # ── subscription mgmt ────────────────────────────────────────────────

    def add(self, codes: list[str]) -> None:
        for c in codes:
            self.subscriptions.add(str(c))

    def remove(self, codes: list[str]) -> None:
        for c in codes:
            self.subscriptions.discard(str(c))

    # ── akshare polling ──────────────────────────────────────────────────

    async def _poll_once(self) -> dict[str, dict]:
        """Fetch akshare spot, filter to subscribed codes, return {code: Quote}.

        Retries up to 3 times on akshare failure (1s between attempts). After
        3 failures, raises and lets poll_loop skip this tick.
        """
        loop = asyncio.get_running_loop()
        last_err: Exception | None = None
        df: pd.DataFrame | None = None
        for attempt in range(3):
            try:
                df = await loop.run_in_executor(None, ak.stock_zh_a_spot_em)
                break
            except Exception as e:
                last_err = e
                log.warning("akshare poll attempt %d/3 failed: %s", attempt + 1, e)
                if attempt < 2:
                    await asyncio.sleep(1.0)
        if df is None:
            raise RuntimeError(f"akshare failed after 3 attempts: {last_err}")

        # Map Chinese column names to wire field names
        df = df.rename(columns=AKSHARE_COL_MAP)
        # Keep only needed columns that exist
        keep = [c for c in AKSHARE_COL_MAP.values() if c in df.columns]
        df = df[keep]
        # Filter to subscribed codes; skip empty frame
        if not self.subscriptions:
            return {}
        df = df[df["code"].isin(self.subscriptions)]
        ts = now_shanghai_ms()
        out: dict[str, dict] = {}
        for _, row in df.iterrows():
            row_dict = {k: row[k] for k in keep}
            try:
                out[row["code"]] = quote_to_dict(row_dict, ts)
            except (KeyError, ValueError, TypeError) as e:
                log.warning("skip bad row %s: %s", row.get("code"), e)
        return out

    async def poll_loop(self) -> None:
        """Single poller task — every POLL_INTERVAL_SECONDS, push update."""
        while True:
            try:
                if is_trading_time():
                    async with self._poll_lock:
                        quotes = await self._poll_once()
                    if quotes:
                        self.last_snapshot.update(quotes)
                        await self._broadcast({"type": "update", "quotes": quotes})
                else:
                    # Off-hours: nothing to push. Status message every minute is enough.
                    pass
            except Exception as e:
                log.exception("poll failed: %s", e)
            await asyncio.sleep(POLL_INTERVAL_SECONDS)

    # ── broadcast ────────────────────────────────────────────────────────

    async def _broadcast(self, msg: dict[str, Any]) -> None:
        if not self.clients:
            return
        data = json.dumps(msg, ensure_ascii=False)
        await asyncio.gather(
            *(self._safe_send(c, data) for c in list(self.clients)),
            return_exceptions=True,
        )

    @staticmethod
    async def _safe_send(client: ServerConnection, data: str) -> None:
        try:
            await client.send(data)
        except websockets.exceptions.ConnectionClosed:
            pass

    # ── WS handler ───────────────────────────────────────────────────────

    async def handle(self, ws: ServerConnection) -> None:
        self.clients.add(ws)
        log.info("client connected (%d total)", len(self.clients))
        try:
            # Send initial snapshot + status
            await ws.send(json.dumps({
                "type": "snapshot",
                "quotes": self.last_snapshot,
            }, ensure_ascii=False))
            await ws.send(json.dumps({
                "type": "status",
                "trading": is_trading_time(),
                "serverTime": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                "reason": None if is_trading_time() else "非交易时段",
            }, ensure_ascii=False))

            async for raw in ws:
                try:
                    msg = json.loads(raw)
                except json.JSONDecodeError:
                    await ws.send(json.dumps({"type": "error", "message": "invalid json"}))
                    continue
                action = msg.get("action")
                codes = msg.get("codes") or []
                if not isinstance(codes, list):
                    await ws.send(json.dumps({"type": "error", "message": "codes must be list"}))
                    continue
                if action == "set":
                    # Replace the entire subscription set (used by Node bridge for sync)
                    self.subscriptions = {str(c) for c in codes}
                elif action in ("add", "subscribe"):
                    self.add(codes)
                elif action in ("remove", "unsubscribe"):
                    self.remove(codes)
                else:
                    await ws.send(json.dumps({"type": "error", "message": f"unknown action: {action}"}))
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            self.clients.discard(ws)
            log.info("client disconnected (%d left)", len(self.clients))


async def main() -> None:
    daemon = QuoteDaemon()
    async with serve(daemon.handle, WS_HOST, WS_PORT):
        log.info("daemon listening on ws://%s:%d", WS_HOST, WS_PORT)
        await daemon.poll_loop()


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        log.info("shutting down")
```

- [ ] **Step 4: 单测 trading-hours**

创建 `scripts/realtime_protocol_test.py`（不进 git，作为本地验证）：

```python
"""Quick sanity check for trading-hours logic. Run: python scripts/realtime_protocol_test.py"""
from datetime import datetime
from realtime_protocol import is_trading_time

cases = [
    # (datetime_naive_shanghai, expected, label)
    (datetime(2026, 8, 12, 9, 29), False, "9:29 weekday — before open"),
    (datetime(2026, 8, 12, 9, 30), True,  "9:30 weekday — open"),
    (datetime(2026, 8, 12, 11, 30), True,  "11:30 weekday — last minute morning"),
    (datetime(2026, 8, 12, 11, 31), False, "11:31 weekday — lunch"),
    (datetime(2026, 8, 12, 13, 0),  True,  "13:00 weekday — afternoon open"),
    (datetime(2026, 8, 12, 15, 0),  True,  "15:00 weekday — last minute"),
    (datetime(2026, 8, 12, 15, 1),  False, "15:01 weekday — close"),
    (datetime(2026, 8, 15, 10, 0), False, "Sat 10:00 — weekend"),
    (datetime(2026, 8, 16, 10, 0), False, "Sun 10:00 — weekend"),
]
fails = 0
for t, expected, label in cases:
    actual = is_trading_time(t)
    ok = actual == expected
    if not ok:
        fails += 1
    print(f"  {'PASS' if ok else 'FAIL'}  {label}: got {actual}, expected {expected}")
print(f"\n{len(cases) - fails}/{len(cases)} PASS")
```

```bash
cd /e/ToolDevelop/Stock/scripts && python realtime_protocol_test.py
```

预期：9/9 PASS。如果 akshare 已安装可跑 `python realtime_daemon.py` 验证 WS server 启动（手测：另起终端用 `wscat -c ws://localhost:8765` 测）。如无 wscat，至少确认进程不 crash。

- [ ] **Step 5: Commit**

```bash
git add scripts/realtime_daemon.py scripts/realtime_protocol.py
git commit -m "feat(realtime): python akshare quote daemon with WS server"
```

---

### Task 3: Node WS bridge skeleton + cookie auth

**Files:**
- Create: `platform/src/realtime-server/types.ts` (WS 协议类型)
- Create: `platform/src/realtime-server/auth.ts` (session cookie 验证，复用 Prisma)
- Create: `platform/src/realtime-server/server.ts` (port 9002 启动器)
- Modify: `platform/package.json` (新增 `ws` 依赖 + `realtime` script)

**前置安装：**
```bash
cd platform && npm install --save ws --legacy-peer-deps
npm install --save-dev @types/ws --legacy-peer-deps
```

**Interfaces:**
- Consumes: `prisma` from `@/lib/prisma`, `getSessionToken` pattern from `@/lib/session`
- Produces:
  - `interface Quote { code, name, price, open, high, low, prev_close, volume, amount, timestamp }` (TypeScript)
  - `function createRealtimeServer(prisma): { start(port: number), stop() }`
  - HTTP server on port 9002 with WS upgrade endpoint at `/`

- [ ] **Step 1: 添加 npm 依赖 + script**

修改 `platform/package.json` `dependencies` 加 `"ws": "^8.18.0"`，`devDependencies` 加 `"@types/ws": "^8.5.10"`。`scripts` 加：

```json
"realtime": "tsx src/realtime-server/server.ts"
```

- [ ] **Step 2: 创建 `platform/src/realtime-server/types.ts`**

```typescript
/**
 * Shared WS message types. Kept in sync with scripts/realtime_protocol.py.
 * Browser clients also use these via /api/realtime/snapshot.
 */

export interface Quote {
  code: string;
  name: string;
  price: number;
  open: number;
  high: number;
  low: number;
  prev_close: number;
  volume: number;
  amount: number;
  timestamp: number;
}

export type ClientMessage =
  | { action: "subscribe"; codes: string[] }
  | { action: "unsubscribe"; codes: string[] };

export type ServerMessage =
  | { type: "snapshot"; quotes: Record<string, Quote> }
  | { type: "update"; quotes: Record<string, Quote> }
  | { type: "status"; trading: boolean; serverTime: string; reason: string | null }
  | { type: "error"; message: string };
```

- [ ] **Step 3: 创建 `platform/src/realtime-server/auth.ts`**

```typescript
/**
 * Validate session cookies against the same Prisma database as Next.js.
 * The realtime-server is a separate process, so it needs its own PrismaClient
 * (still pointed at the same MySQL via DATABASE_URL).
 */
import type { PrismaClient } from "@prisma/client";

const COOKIE_NAME = "sp_session";

export async function validateSessionCookie(
  prisma: PrismaClient,
  cookieHeader: string | undefined
): Promise<{ userId: number; username: string; permissions: string[] } | null> {
  if (!cookieHeader) return null;

  // Parse cookie header manually (no Next.js cookies() helper available here)
  const token = cookieHeader
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1);
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { token },
    include: {
      user: {
        include: {
          roles: {
            include: {
              role: {
                include: {
                  permissions: { include: { permission: true } },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!session || session.expiresAt < new Date()) return null;
  if (!session.user.isActive) return null;

  const permissions = new Set<string>();
  for (const ur of session.user.roles) {
    for (const rp of ur.role.permissions) {
      permissions.add(rp.permission.code);
    }
  }

  return {
    userId: session.user.id,
    username: session.user.username,
    permissions: Array.from(permissions),
  };
}
```

- [ ] **Step 4: 创建 `platform/src/realtime-server/server.ts`**

```typescript
/**
 * Realtime WS bridge server. Runs on port 9002.
 *
 * Responsibilities (this task: skeleton + auth only):
 *   - HTTP server with WS upgrade
 *   - Validate session cookie + permissions before upgrade accepted
 *   - Stub: accepts subscribe/unsubscribe, echoes nothing yet
 *
 * Task 4 adds: subscription manager, Python bridge, fan-out.
 */
import http from "http";
import { PrismaClient } from "@prisma/client";
import { WebSocketServer, type WebSocket } from "ws";
import { validateSessionCookie } from "./auth";
import type { ClientMessage, ServerMessage } from "./types";

const PORT = Number(process.env.REALTIME_PORT ?? 9002);

const log = {
  info: (msg: string) => console.log(`[realtime] ${msg}`),
  warn: (msg: string) => console.warn(`[realtime] ${msg}`),
};

interface AuthedSocket extends WebSocket {
  userId: number;
  username: string;
}

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const httpServer = http.createServer((req, res) => {
    // Health check endpoint for the dev startup probe
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", async (req, socket, head) => {
    const auth = await validateSessionCookie(prisma, req.headers.cookie);
    if (!auth) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!auth.permissions.includes("realtime:read")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      (ws as AuthedSocket).userId = auth.userId;
      (ws as AuthedSocket).username = auth.username;
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const authed = ws as AuthedSocket;
    send(ws, {
      type: "status",
      trading: false, // Task 4 wires the real isTradingTime call
      serverTime: new Date().toISOString(),
      reason: "skeleton — Task 3",
    });

    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: "error", message: "invalid json" });
        return;
      }
      if (msg.action === "subscribe" || msg.action === "unsubscribe") {
        // Task 4 will route these to the subscription manager.
        // For now, just ack.
        log.info(`user ${authed.userId} (${authed.username}) ${msg.action} ${msg.codes.length} codes`);
      }
    });

    ws.on("close", () => {
      log.info(`user ${authed.userId} disconnected`);
    });
  });

  httpServer.listen(PORT, () => {
    log.info(`realtime-server listening on :${PORT}`);
  });

  // Graceful shutdown on SIGINT/SIGTERM
  const shutdown = async () => {
    log.info("shutting down");
    wss.close();
    httpServer.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("[realtime] fatal:", e);
  process.exit(1);
});
```

- [ ] **Step 5: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

预期：exit 0。

- [ ] **Step 6: 启动 + 验证**

启动服务：
```bash
cd platform && npm run realtime &
```

预期日志：`[realtime] realtime-server listening on :9002`。

无 cookie curl 测：
```bash
curl -i http://localhost:9002/healthz
```
预期：`HTTP/1.1 200 OK`。

无 cookie WS 测（手测可用 `wscat`，无 wscat 时跳过）：
```bash
npx wscat -c ws://localhost:9002
# 预期：Handshake failed with status code 401
```

跳过 wscat 时，至少确认 `tsc` exit 0 + healthz 返回 200 + Node 进程不 crash。

```bash
# 停掉
kill %1
```

- [ ] **Step 7: Commit**

```bash
git add platform/package.json platform/src/realtime-server/
git commit -m "feat(realtime): Node WS bridge skeleton with cookie auth"
```

---

### Task 4: Subscription manager + Python bridge + fan-out

**Files:**
- Create: `platform/src/realtime-server/subscription-manager.ts`
- Create: `platform/src/realtime-server/python-bridge.ts`
- Create: `platform/src/lib/is-trading-time.ts` (Node 端实现)
- Modify: `platform/src/realtime-server/server.ts` (替换 skeleton，集成两个 manager)

**Interfaces:**
- Consumes: WS connections from server.ts, `Quote`/`ServerMessage` types
- Produces:
  - `class SubscriptionManager`:
    - `addClient(ws, userId): void`
    - `removeClient(ws): void`
    - `subscribe(ws, codes): void` — adds to client's set, augments global union
    - `unsubscribe(ws, codes): void`
    - `onUpdate(handler: (quotes: Record<string, Quote>) => void): void`
    - `getUnion(): Set<string>`
  - `class PythonBridge`:
    - `start(): Promise<void>` — connect ws://localhost:8765, reconnect on drop (every 10s)
    - `setSubscriptions(codes: Set<string>): void`
    - `onQuote(handler: (msg: ServerMessage) => void): void`
    - `stop(): void`
  - `function isTradingTime(now?: Date): boolean` from `@/lib/is-trading-time`

- [ ] **Step 1: 创建 `platform/src/lib/is-trading-time.ts`**

```typescript
/**
 * A-share trading hours. Mon-Fri 9:30-11:30 / 13:00-15:00 Asia/Shanghai.
 * Holidays not recognized — non-trading days will simply yield prev_close
 * quotes from akshare, which the UI flags.
 */
const SHANGHAI_TZ = "Asia/Shanghai";

export function isTradingTime(now: Date = new Date()): boolean {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: SHANGHAI_TZ,
    hour12: false,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  const parts = fmt.formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value;
  if (weekday !== "Mon" && weekday !== "Tue" && weekday !== "Wed" && weekday !== "Thu" && weekday !== "Fri") {
    return false;
  }
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const t = hour * 60 + minute;
  const morning = 9 * 60 + 30 <= t && t <= 11 * 60 + 30;
  const afternoon = 13 * 60 <= t && t <= 15 * 60;
  return morning || afternoon;
}

export function nowShanghaiMs(): number {
  // Use Asia/Shanghai offset (UTC+8) without relying on the runtime TZ
  const now = new Date();
  const utcMs = now.getTime() + now.getTimezoneOffset() * 60_000;
  return utcMs + 8 * 60 * 60 * 1000;
}
```

- [ ] **Step 2: 创建 `platform/src/realtime-server/subscription-manager.ts`**

```typescript
/**
 * Per-client subscription tracker + global union for Python daemon.
 *
 * Each connected WS client has its own set of subscribed codes. The
 * SubscriptionManager maintains a global union across all clients and
 * notifies subscribers when that union changes.
 */
import type { WebSocket } from "ws";
import type { ServerMessage, Quote } from "./types";

type UpdateHandler = (quotes: Record<string, Quote>) => void;
type UnionChangeHandler = (union: Set<string>) => void;

export class SubscriptionManager {
  private perClient = new Map<WebSocket, Set<string>>();
  private union = new Set<string>();
  private updateHandlers: UpdateHandler[] = [];
  private unionChangeHandlers: UnionChangeHandler[] = [];
  /** Last received quotes per code, used to send snapshot to new clients. */
  private lastQuotes = new Map<string, Quote>();

  onUpdate(h: UpdateHandler): void {
    this.updateHandlers.push(h);
  }

  /** Called whenever the global union of subscriptions changes (after addClient,
   * removeClient, subscribe, unsubscribe). Handlers should not mutate the
   * SubscriptionManager state synchronously. */
  onUnionChange(h: UnionChangeHandler): void {
    this.unionChangeHandlers.push(h);
  }

  setLastQuotes(quotes: Record<string, Quote>): void {
    for (const [code, q] of Object.entries(quotes)) {
      this.lastQuotes.set(code, q);
    }
    for (const h of this.updateHandlers) h(quotes);
  }

  addClient(ws: WebSocket): void {
    this.perClient.set(ws, new Set());
  }

  removeClient(ws: WebSocket): void {
    const set = this.perClient.get(ws);
    this.perClient.delete(ws);
    if (set) this.recomputeUnion();
  }

  subscribe(ws: WebSocket, codes: string[]): void {
    const set = this.perClient.get(ws);
    if (!set) return;
    for (const c of codes) set.add(c);
    this.recomputeUnion();
  }

  unsubscribe(ws: WebSocket, codes: string[]): void {
    const set = this.perClient.get(ws);
    if (!set) return;
    for (const c of codes) set.delete(c);
    this.recomputeUnion();
  }

  /** For each client, compute the subset of `quotes` that client is interested
   * in and call `send(ws, { type: "update", quotes: filtered })` if non-empty. */
  forEachClientInterest(
    quotes: Record<string, Quote>,
    send: (ws: WebSocket, msg: ServerMessage) => void,
  ): void {
    for (const [ws, codes] of this.perClient) {
      const filtered: Record<string, Quote> = {};
      for (const code of Object.keys(quotes)) {
        if (codes.has(code)) filtered[code] = quotes[code];
      }
      if (Object.keys(filtered).length > 0) {
        send(ws, { type: "update", quotes: filtered });
      }
    }
  }

  snapshotForClient(ws: WebSocket): Record<string, Quote> {
    const set = this.perClient.get(ws);
    if (!set) return {};
    const out: Record<string, Quote> = {};
    for (const code of set) {
      const q = this.lastQuotes.get(code);
      if (q) out[code] = q;
    }
    return out;
  }

  /** Cached snapshot for an arbitrary set of codes (used by the HTTP /snapshot
   * endpoint). Returns only codes that have at least one cached quote. */
  snapshotForCodes(codes: string[]): Record<string, Quote> {
    const out: Record<string, Quote> = {};
    for (const code of codes) {
      const q = this.lastQuotes.get(code);
      if (q) out[code] = q;
    }
    return out;
  }

  getUnion(): Set<string> {
    return new Set(this.union);
  }

  private recomputeUnion(): void {
    const next = new Set<string>();
    for (const set of this.perClient.values()) {
      for (const c of set) next.add(c);
    }
    this.union = next;
    for (const h of this.unionChangeHandlers) h(this.union);
  }
}
```

- [ ] **Step 3: 创建 `platform/src/realtime-server/python-bridge.ts`**

```typescript
/**
 * Persistent WS client to the Python akshare daemon.
 * Reconnects every 10s on disconnect. Pushes subscription set on connect +
 * whenever it changes.
 */
import WebSocket from "ws";
import type { ClientMessage, ServerMessage, Quote } from "./types";

const PYTHON_WS_URL = process.env.PYTHON_WS_URL ?? "ws://localhost:8765";
const RECONNECT_DELAY_MS = 10_000;

export type QuoteHandler = (msg: ServerMessage) => void;

export class PythonBridge {
  private ws: WebSocket | null = null;
  private subscriptions = new Set<string>();
  private handlers: QuoteHandler[] = [];
  private reconnectTimer: NodeJS.Timeout | null = null;

  onQuote(h: QuoteHandler): void {
    this.handlers.push(h);
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  setSubscriptions(codes: Set<string>): void {
    this.subscriptions = new Set(codes);
    this.sendIfOpen({ action: "set", codes: Array.from(codes) });
  }

  private connect(): void {
    try {
      this.ws = new WebSocket(PYTHON_WS_URL);
    } catch (e) {
      console.warn("[python-bridge] failed to construct WS:", e);
      this.scheduleReconnect();
      return;
    }
    this.ws.on("open", () => {
      console.log("[python-bridge] connected");
      this.sendIfOpen({ action: "set", codes: Array.from(this.subscriptions) });
    });
    this.ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString()) as ServerMessage;
        for (const h of this.handlers) h(msg);
      } catch (e) {
        console.warn("[python-bridge] bad message:", e);
      }
    });
    this.ws.on("close", () => {
      console.warn("[python-bridge] disconnected, will retry in 10s");
      this.ws = null;
      this.scheduleReconnect();
    });
    this.ws.on("error", (e) => {
      console.warn("[python-bridge] error:", e.message);
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, RECONNECT_DELAY_MS);
  }

  private sendIfOpen(msg: ClientMessage | { action: "set"; codes: string[] }): void {
    if (this.ws && this.ws.readyState === this.ws.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }
}
```

**Note:** Python daemon 当前只认 `subscribe`/`unsubscribe`。T8 之前我们改 Python daemon 也接受 `{action: "set", codes: [...]}` 用于简单同步；或者 Node 端 diff 后增量发 subscribe/unsubscribe。**为简化**：Step 4 同时修改 Python daemon 增加 `set` action 处理（diff 在下一个 step）。

- [ ] **Step 4: 修改 `scripts/realtime_daemon.py` 支持 `set` action**

在 `daemon.handle` 的 action 分支加：

```python
                elif action == "set":
                    # Replace the entire subscription set
                    self.subscriptions = {str(c) for c in codes}
                elif action in ("add", "subscribe"):
                    self.add(codes)
                elif action in ("remove", "unsubscribe"):
                    self.remove(codes)
                else:
                    await ws.send(json.dumps({"type": "error", "message": f"unknown action: {action}"}))
```

- [ ] **Step 5: 修改 `platform/src/realtime-server/server.ts`**

替换 Task 3 的 skeleton，实现：
- WS auth 后 client 加入 SubscriptionManager
- 收到 client `subscribe`/`unsubscribe` → 调 manager → 更新 PythonBridge.setSubscriptions
- 收到 Python `update` → manager.setLastQuotes + 转发给所有订阅了该 code 的 client
- 收到 Python `snapshot`/`status` → 缓存 + 仅在 connection 时发给新 client 的 snapshot
- 定期推 `status`（每 30s 或 Python 推送时同步）

完整文件：

```typescript
import http from "http";
import { PrismaClient } from "@prisma/client";
import { WebSocketServer, type WebSocket } from "ws";
import { validateSessionCookie } from "./auth";
import { SubscriptionManager } from "./subscription-manager";
import { PythonBridge } from "./python-bridge";
import { isTradingTime, nowShanghaiMs } from "@/lib/is-trading-time";
import type { ClientMessage, ServerMessage, Quote } from "./types";

const PORT = Number(process.env.REALTIME_PORT ?? 9002);
const log = {
  info: (m: string) => console.log(`[realtime] ${m}`),
  warn: (m: string) => console.warn(`[realtime] ${m}`),
};

interface AuthedSocket extends WebSocket {
  userId: number;
  username: string;
}

function send(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function statusMessage(): ServerMessage {
  const trading = isTradingTime();
  return {
    type: "status",
    trading,
    serverTime: new Date().toISOString(),
    reason: trading ? null : "非交易时段",
  };
}

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const subs = new SubscriptionManager();
  const bridge = new PythonBridge();

  bridge.onQuote((msg) => {
    if (msg.type === "update") {
      subs.setLastQuotes(msg.quotes);
      subs.forEachClientInterest(msg.quotes, send);
    }
  });

  bridge.start();

  // Whenever the global union of subscriptions changes, push it to the
  // Python daemon so it knows which codes to poll.
  subs.onUnionChange((union) => {
    bridge.setSubscriptions(union);
  });

  const httpServer = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", async (req, socket, head) => {
    const auth = await validateSessionCookie(prisma, req.headers.cookie);
    if (!auth) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    if (!auth.permissions.includes("realtime:read")) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      (ws as AuthedSocket).userId = auth.userId;
      (ws as AuthedSocket).username = auth.username;
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws: WebSocket) => {
    const authed = ws as AuthedSocket;
    subs.addClient(ws);
    log.info(`user ${authed.userId} (${authed.username}) connected`);

    send(ws, statusMessage());
    const snapshot = subs.snapshotForClient(ws);
    send(ws, { type: "snapshot", quotes: snapshot });

    ws.on("message", (raw) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        send(ws, { type: "error", message: "invalid json" });
        return;
      }
      if (msg.action === "subscribe") subs.subscribe(ws, msg.codes);
      else if (msg.action === "unsubscribe") subs.unsubscribe(ws, msg.codes);
    });

    ws.on("close", () => {
      subs.removeClient(ws);
      log.info(`user ${authed.userId} disconnected`);
    });
  });

  // Push a status refresh every 60s so off-hours clients learn about state changes
  setInterval(() => {
    const status = statusMessage();
    for (const ws of wss.clients) send(ws, status);
  }, 60_000);

  httpServer.listen(PORT, () => log.info(`listening on :${PORT}`));

  const shutdown = async () => {
    log.info("shutting down");
    bridge.stop();
    wss.close();
    httpServer.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("[realtime] fatal:", e);
  process.exit(1);
});
```

- [ ] **Step 6: tsc 验证**

```bash
cd platform && npx tsc --noEmit
```

预期：exit 0。

- [ ] **Step 7: 启动 3 个进程 + 测**

```bash
# terminal 1: Next.js
cd platform && PORT=9001 npm run dev &

# terminal 2: Node WS bridge
cd platform && npm run realtime &

# terminal 3: Python daemon
cd /e/ToolDevelop/Stock/scripts && python realtime_daemon.py &
```

登录拿 cookie（用之前的 `/api/auth/login` 流程，`/tmp/c.txt` 存 cookie jar）：

```bash
curl -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  -d @- <<EOF
{"username":"admin","password":"admin123"}
EOF
```

WS 连接测试：
```bash
# 用 node 一行脚本测试
node -e '
const WebSocket = require("ws");
const fs = require("fs");
const cookie = fs.readFileSync("/tmp/c.txt", "utf8").match(/sp_session\s+([^\s]+)/)?.[1];
console.log("cookie:", cookie?.slice(0,10)+"...");
const ws = new WebSocket("ws://localhost:9002", { headers: { Cookie: `sp_session=${cookie}` } });
ws.on("open", () => { console.log("open"); ws.send(JSON.stringify({action:"subscribe", codes:["600000"]})); });
ws.on("message", (m) => { console.log("msg:", m.toString().slice(0,200)); });
setTimeout(() => process.exit(0), 8000);
' 2>&1 | head -30
```

预期：连接成功 + 收到 `snapshot`（可能为空，因为是新连接）+ 收到 `status` + （如果 600000 在 Python 订阅集合中）收到 `update` 含 `600000` 报价。

如果 Python daemon 不在交易时段，`update` 不会到达 — 这是预期行为。可用 `python realtime_protocol_test.py` 单独验证 trading-hours 逻辑。

- [ ] **Step 8: Commit**

```bash
git add platform/src/realtime-server/ platform/src/lib/is-trading-time.ts scripts/realtime_daemon.py
git commit -m "feat(realtime): subscription manager + Python bridge + fan-out"
```

---

### Task 5: REST API routes

**Files:**
- Create: `platform/src/app/api/realtime/watchlist/route.ts`
- Create: `platform/src/app/api/realtime/watchlist/[code]/route.ts`
- Create: `platform/src/app/api/realtime/snapshot/route.ts`
- Create: `platform/src/app/api/realtime/default-list/route.ts`
- Create: `platform/src/app/api/stocks/search/route.ts` (lightweight search for the realtime add-stock Modal; `dataService.listStocks` is too heavy)
- Create: `platform/src/lib/realtime-constants.ts`
- Modify: `platform/src/lib/data-service.ts` (add `getTopByAmount(n: number): Promise<string[]>` using DuckDB CTE) — this is a Phase 2 file but the addition is purely additive (new method, no changes to existing API).

**Interfaces:**
- Consumes: `@/lib/auth`, `@/lib/prisma`, `dataService` from Phase 2, `MAX_WATCHLIST_SIZE`
- Produces:
  - `GET /api/realtime/watchlist` → `{ codes: string[] }`
  - `POST /api/realtime/watchlist` body `{ code: string }` → `{ codes: string[] }` (updated list)
  - `DELETE /api/realtime/watchlist/:code` → `{ codes: string[] }`
  - `GET /api/realtime/snapshot?codes=a,b,c` → `{ quotes: Record<string, Quote> }` (从 Node WS bridge 转发或本地计算)
  - `GET /api/realtime/default-list` → `{ codes: string[] }` (Top 30 by 最新交易日 成交额)
  - `GET /api/stocks/search?q=xxx&limit=20` → `{ items: Array<{ code, name, market }> }` (lightweight LIKE search for add-stock Modal)

- [ ] **Step 1: 创建 `platform/src/lib/realtime-constants.ts`**

```typescript
export const MAX_WATCHLIST_SIZE = 200;

/** Quote field used for default-list ranking. */
export const DEFAULT_LIST_SIZE = 30;
/** In-process cache TTL for default-list to avoid hammering DuckDB. */
export const DEFAULT_LIST_CACHE_MS = 5 * 60 * 1000;
```

- [ ] **Step 2: 创建 `platform/src/app/api/realtime/watchlist/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";
import { MAX_WATCHLIST_SIZE } from "@/lib/realtime-constants";

export const runtime = "nodejs";

export async function GET() {
  const user = await requirePermission("realtime:read");
  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((r) => r.code) });
}

export async function POST(req: NextRequest) {
  const user = await requirePermission("realtime:read");
  const body = (await req.json().catch(() => null)) as { code?: string } | null;
  if (!body || typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
    return NextResponse.json({ error: "code must be 6-digit string" }, { status: 400 });
  }
  // Validate against stock_list so we don't accept garbage codes
  const stock = await dataService.getStock(body.code);
  if (!stock) {
    return NextResponse.json({ error: "unknown code" }, { status: 400 });
  }

  const existing = await prisma.userWatchlist.count({ where: { userId: user.id } });
  const alreadyHas = await prisma.userWatchlist.findUnique({
    where: { userId_code: { userId: user.id, code: body.code } },
  });
  if (!alreadyHas && existing >= MAX_WATCHLIST_SIZE) {
    return NextResponse.json({ error: `watchlist full (max ${MAX_WATCHLIST_SIZE})` }, { status: 400 });
  }

  if (!alreadyHas) {
    await prisma.userWatchlist.create({ data: { userId: user.id, code: body.code } });
  }

  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((r) => r.code) });
}
```

- [ ] **Step 3: 创建 `platform/src/app/api/realtime/watchlist/[code]/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ code: string }> }) {
  const user = await requirePermission("realtime:read");
  const { code } = await ctx.params;
  if (!/^\d{6}$/.test(code)) {
    return NextResponse.json({ error: "invalid code" }, { status: 400 });
  }
  await prisma.userWatchlist.deleteMany({
    where: { userId: user.id, code },
  });
  const rows = await prisma.userWatchlist.findMany({
    where: { userId: user.id },
    select: { code: true },
    orderBy: { createdAt: "asc" },
  });
  return NextResponse.json({ codes: rows.map((r) => r.code) });
}
```

- [ ] **Step 4: 创建 `platform/src/app/api/realtime/snapshot/route.ts`**

snapshot 转发到 Node WS bridge (port 9002) — 或者当 WS bridge 不可用时返回空。本 phase 简化为：始终转发到 WS bridge；bridge 不在线时返回 `{ quotes: {} }`。

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

const BRIDGE_URL = process.env.REALTIME_BRIDGE_URL ?? "http://localhost:9002";

export async function GET(req: NextRequest) {
  await requirePermission("realtime:read");
  const codesParam = req.nextUrl.searchParams.get("codes") ?? "";
  const codes = codesParam.split(",").filter((c) => /^\d{6}$/.test(c));
  if (codes.length === 0) {
    return NextResponse.json({ quotes: {} });
  }

  // Ask the bridge for cached quotes via a tiny REST endpoint we'll add
  // — or fall back to empty if not implemented yet. Phase 8 keeps it simple:
  // just return empty; clients fill in via WS updates.
  try {
    const r = await fetch(`${BRIDGE_URL}/snapshot?codes=${codes.join(",")}`, {
      signal: AbortSignal.timeout(2000),
    });
    if (r.ok) {
      const data = (await r.json()) as { quotes: Record<string, unknown> };
      return NextResponse.json({ quotes: data.quotes });
    }
  } catch {
    // Bridge not running — return empty snapshot. UI will populate via WS.
  }
  return NextResponse.json({ quotes: {} });
}
```

**需要**：在 Node WS bridge 加 `/snapshot` HTTP endpoint。修改 `realtime-server/server.ts`：

```typescript
const httpServer = http.createServer(async (req, res) => {
  if (req.url === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    return;
  }
  if (req.url?.startsWith("/snapshot")) {
    const url = new URL(req.url, "http://localhost");
    const codes = (url.searchParams.get("codes") ?? "")
      .split(",")
      .filter((c) => /^\d{6}$/.test(c));
    const snap = subs.snapshotForCodes(codes); // new method
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ quotes: snap }));
    return;
  }
  res.writeHead(404);
  res.end();
});
```

> `SubscriptionManager.snapshotForCodes(codes: string[])` is already present (added in T4). No additional subscription-manager changes needed in T5.

- [ ] **Step 5: 创建 `platform/src/app/api/realtime/default-list/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { dataService } from "@/lib/data-service";
import { DEFAULT_LIST_CACHE_MS } from "@/lib/realtime-constants";

export const runtime = "nodejs";

interface CachedEntry {
  codes: string[];
  expiresAt: number;
}

let cache: CachedEntry | null = null;

export async function GET() {
  await requirePermission("realtime:read");
  const now = Date.now();
  if (cache && cache.expiresAt > now) {
    return NextResponse.json({ codes: cache.codes });
  }
  // Real Top-N by latest-trading-day 成交额. DuckDB CTE:
  //   QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) = 1
  // picks each code's most recent row's amount; we then ORDER BY amount DESC
  // and LIMIT N. Implemented in dataService.getTopByAmount (see Step 5.5).
  const codes = await dataService.getTopByAmount(30);
  cache = { codes, expiresAt: now + DEFAULT_LIST_CACHE_MS };
  return NextResponse.json({ codes });
}
```

- [ ] **Step 5.5: 在 `data-service.ts` 添加 `getTopByAmount(n)` 方法**

在 `DataService` 类（`platform/src/lib/data-service.ts`）加一个新方法，使用 DuckDB CTE 取最新交易日成交额 Top N：

```typescript
  /**
   * Top N stocks by latest-trading-day 成交额. Uses a DuckDB QUALIFY/ROW_NUMBER
   * CTE to pick each code's most recent row's `amount`, then ORDER BY DESC.
   * Pure read; safe to cache the result for ~5 minutes.
   */
  async getTopByAmount(n: number): Promise<string[]> {
    await this.ensureReady();
    const { conn } = this.state!;
    // Glob: every daily code file, skip _progress.parquet (different schema).
    const dailyGlob = "../data/daily/[0-9]*.parquet";
    const sql = `
      SELECT code
      FROM read_parquet('${dailyGlob}')
      WHERE amount IS NOT NULL
      QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) = 1
      ORDER BY amount DESC
      LIMIT ${Math.max(1, Math.floor(n))}
    `;
    const reader = await conn.runAndReadAll(sql);
    const codes: string[] = [];
    for (const row of reader.getRows()) {
      codes.push(String(row[0]));
    }
    return codes;
  }
```

放置在 `searchStocks` 之后、`getProgress` 之前。具体行数由你读 data-service.ts 时定位。

- [ ] **Step 5.6: 创建 `platform/src/app/api/stocks/search/route.ts`**

T6 的添加股票 Modal 需要一个轻量搜索接口。`/api/stocks` 是分页列表，过重。`dataService.listStocks({q})` 在 stock_list parquet 上做 LIKE 查询，返回的字段够用。复用 `dataService.listStocks`：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { dataService } from "@/lib/data-service";

export const runtime = "nodejs";

interface SearchHit {
  code: string;
  name: string;
  market: string;
}

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (q.length === 0) {
    return NextResponse.json({ items: [] });
  }
  // dataService.listStocks already filters by `q` against code + name LIKE.
  // We cap to 20 hits for the Modal's responsiveness.
  const { items } = await dataService.listStocks({ q, page: 1, pageSize: 20 });
  const out: SearchHit[] = items.map((it) => ({
    code: it.code,
    name: it.name,
    market: it.market,
  }));
  return NextResponse.json({ items: out });
}
```

> 如果 `dataService.listStocks` 当前的 filter shape 不支持 `q`，请先 Read `data-service.ts` 确认（Phase 2 screener 应该已经支持），必要时扩展。T5 范围内可以小改 `listStocks` 签名/实现——它是 Phase 2 文件，添加新功能不算破坏性变更。

- [ ] **Step 6: tsc + 端到端 curl 验证**

```bash
cd platform && npx tsc --noEmit  # exit 0

# 假设 dev server 跑在 :9001，admin cookie 在 /tmp/c.txt
curl -b /tmp/c.txt http://localhost:9001/api/realtime/watchlist
# 预期：{"codes": []} （空）

curl -b /tmp/c.txt -X POST http://localhost:9001/api/realtime/watchlist \
  -H "Content-Type: application/json" -d '{"code":"600000"}'
# 预期：{"codes": ["600000"]}

curl -b /tmp/c.txt http://localhost:9001/api/realtime/default-list
# 预期：{"codes": ["600519", ... 30 个]}

curl -b /tmp/c.txt "http://localhost:9001/api/realtime/snapshot?codes=600000"
# 预期：{"quotes": {}}（WS bridge 还没收到 update）或含 600000

curl -b /tmp/c.txt "http://localhost:9001/api/stocks/search?q=600000"
# 预期：{"items": [{"code":"600000","name":"浦发银行","market":"上交所"}]}
```

- [ ] **Step 7: Commit**

```bash
git add platform/src/app/api/realtime/ platform/src/app/api/stocks/search/ platform/src/lib/realtime-constants.ts platform/src/lib/data-service.ts platform/src/realtime-server/
git commit -m "feat(realtime): REST routes for watchlist, snapshot, default-list, stocks search"
```

---

### Task 6: /realtime 前端页面 + WS 客户端

**Files:**
- Create: `platform/src/app/(dashboard)/realtime/page.tsx`
- Create: `platform/src/app/(dashboard)/realtime/RealtimePage.tsx`
- Create: `platform/src/components/RealtimeQuoteRow.tsx`
- Create: `platform/src/lib/use-realtime-ws.ts` (hook)

**Interfaces:**
- Consumes: WS message types, antd components, `useState`/`useEffect`
- Produces:
  - Server `page.tsx` that renders `<RealtimePage />` after auth
  - Client `RealtimePage.tsx`:
    - mount: `GET /api/realtime/watchlist` + `GET /api/realtime/snapshot` + open WS
    - WS reconnect with backoff
    - 表格 columns: code / name / price / change / change_pct / volume / amount / timestamp / 操作(删除)
    - 添加股票：Modal + Select 搜索 `/api/stocks/search?q=...`（已存在）
    - 交易时段 banner
  - `<RealtimeQuoteRow>`: 单行（涨绿跌红配色）

- [ ] **Step 1: 创建 WS hook `platform/src/lib/use-realtime-ws.ts`**

```typescript
"use client";
import { useEffect, useRef, useState } from "react";
import type { ClientMessage, ServerMessage } from "@/realtime-server/types";

type Status = "connecting" | "open" | "reconnecting" | "closed";

interface Options {
  url: string;
  onMessage: (msg: ServerMessage) => void;
  /** Called when the WS closes with code 1006/4401 (auth failure). Used to
   *  redirect to /login. If omitted, the hook silently reconnects. */
  onAuthFailed?: () => void;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 30000];

export function useRealtimeWs({ url, onMessage, onAuthFailed }: Options): {
  status: Status;
  send: (msg: ClientMessage) => void;
} {
  const [status, setStatus] = useState<Status>("connecting");
  const wsRef = useRef<WebSocket | null>(null);
  const attemptRef = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;

    const connect = () => {
      if (!mountedRef.current) return;
      setStatus(attemptRef.current === 0 ? "connecting" : "reconnecting");

      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        attemptRef.current = 0;
        setStatus("open");
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as ServerMessage;
          onMessage(msg);
        } catch {
          /* ignore */
        }
      };
      ws.onclose = (ev) => {
        if (!mountedRef.current) return;
        // Auth failure: cookie expired or revoked. Don't reconnect; let the
        // caller redirect to /login. Node WS bridge uses HTTP 401 close (1006).
        if ((ev.code === 1006 || ev.code === 4401) && onAuthFailed) {
          setStatus("closed");
          onAuthFailed();
          return;
        }
        setStatus("reconnecting");
        const delay = BACKOFF_MS[Math.min(attemptRef.current, BACKOFF_MS.length - 1)];
        attemptRef.current += 1;
        reconnectTimer.current = setTimeout(connect, delay);
      };
      ws.onerror = () => {
        ws.close();
      };
    };

    connect();

    return () => {
      mountedRef.current = false;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
      wsRef.current?.close();
    };
  }, [url, onMessage, onAuthFailed]);

  const send = (msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  };

  return { status, send };
}
```

- [ ] **Step 2: 创建 `platform/src/components/RealtimeQuoteRow.tsx`**

```tsx
"use client";
import type { Quote } from "@/realtime-server/types";

interface Props {
  /** The watchlist code — always present so a row can render even before the
   *  first WS quote arrives. */
  code: string;
  /** Optional cached name from the add-stock Modal hit. Renders as `—` until
   *  the WS quote (which carries `name`) arrives. */
  nameFallback?: string;
  quote?: Quote;
  onRemove?: () => void;
}

const PLACEHOLDER = "—";

function fmtNum(v: number, digits = 2): string {
  return v.toFixed(digits);
}

function fmtVolume(v: number): string {
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(2)}亿`;
  if (v >= 10_000) return `${(v / 10_000).toFixed(2)}万`;
  return String(v);
}

export function RealtimeQuoteRow({ code, nameFallback, quote, onRemove }: Props) {
  const hasQuote = Boolean(quote);
  const change = hasQuote ? quote!.price - quote!.prev_close : 0;
  const changePct = hasQuote ? (change / quote!.prev_close) * 100 : 0;
  const isUp = change > 0;
  const isDown = change < 0;
  const color = hasQuote ? (isUp ? "#cf1322" : isDown ? "#389e0d" : undefined) : undefined;
  const ts = hasQuote ? new Date(quote!.timestamp) : null;
  const timeStr = ts
    ? `${String(ts.getHours()).padStart(2, "0")}:${String(ts.getMinutes()).padStart(2, "0")}:${String(ts.getSeconds()).padStart(2, "0")}`
    : PLACEHOLDER;

  return (
    <tr style={{ opacity: hasQuote ? 1 : 0.5 }}>
      <td style={{ padding: "6px 8px" }}>{code}</td>
      <td style={{ padding: "6px 8px" }}>{hasQuote ? quote!.name : nameFallback ?? PLACEHOLDER}</td>
      <td style={{ padding: "6px 8px", textAlign: "right", color, fontWeight: 600 }}>
        {hasQuote ? fmtNum(quote!.price, 2) : PLACEHOLDER}
      </td>
      <td style={{ padding: "6px 8px", textAlign: "right", color }}>
        {hasQuote ? `${isUp ? "+" : ""}${fmtNum(change, 3)}` : PLACEHOLDER}
      </td>
      <td style={{ padding: "6px 8px", textAlign: "right", color }}>
        {hasQuote ? `${isUp ? "+" : ""}${fmtNum(changePct, 2)}%` : PLACEHOLDER}
      </td>
      <td style={{ padding: "6px 8px", textAlign: "right" }}>{hasQuote ? fmtVolume(quote!.volume) : PLACEHOLDER}</td>
      <td style={{ padding: "6px 8px", textAlign: "right" }}>{hasQuote ? fmtVolume(quote!.amount) : PLACEHOLDER}</td>
      <td style={{ padding: "6px 8px", textAlign: "right", color: "#999" }}>{timeStr}</td>
      <td style={{ padding: "6px 8px", textAlign: "center" }}>
        {onRemove ? (
          <a onClick={onRemove} style={{ color: "#999", cursor: "pointer" }}>
            ×
          </a>
        ) : null}
      </td>
    </tr>
  );
}
```

- [ ] **Step 3: 创建 `platform/src/app/(dashboard)/realtime/RealtimePage.tsx`**

Notes:
- 401 redirect: pass `onAuthFailed={() => { window.location.href = "/login"; }}` to `useRealtimeWs`.
- Subscribe-on-change: track a `Set<string>` of codes already synced to the server (via subscribe messages); on every (status === "open" AND codes change) recompute the diff and send only the delta (no full re-subscribe on every render).
- Render from `codes` (not `sortedQuotes`): freshly-added codes must appear immediately with `quote=undefined` (row renders `—` placeholder).
- Debounce `onSearch` by 250 ms (timer ref) to avoid hammering `/api/stocks/search` on every keystroke.
- "使用 Top 30 默认关注" button next to "+ 添加股票": calls `GET /api/realtime/default-list`, replaces codes (after merge if user has any), sends subscribe with the delta.

```tsx
"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Card,
  Input,
  Modal,
  Space,
  Tag,
  Typography,
  message,
} from "antd";
import { useRealtimeWs } from "@/lib/use-realtime-ws";
import { RealtimeQuoteRow } from "@/components/RealtimeQuoteRow";
import type { Quote, ServerMessage } from "@/realtime-server/types";

const WS_URL = process.env.NEXT_PUBLIC_REALTIME_WS_URL ?? "ws://localhost:9002";
const MAX_WATCHLIST = 200;
const SEARCH_DEBOUNCE_MS = 250;

interface StockSearchHit {
  code: string;
  name: string;
  market: string;
}

export function RealtimePage() {
  const [codes, setCodes] = useState<string[]>([]);
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  // nameFallback[code] = last-seen name from the search Modal — survives until
  // the first WS snapshot arrives for that code (which carries the real name).
  const [nameFallback, setNameFallback] = useState<Record<string, string>>({});
  const [trading, setTrading] = useState(true);
  const [statusReason, setStatusReason] = useState<string | null>(null);
  const [wsStatus, setWsStatus] = useState<string>("connecting");
  const [addOpen, setAddOpen] = useState(false);
  const [searchQ, setSearchQ] = useState("");
  const [hits, setHits] = useState<StockSearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  const onMessage = useCallback((msg: ServerMessage) => {
    if (msg.type === "snapshot" || msg.type === "update") {
      setQuotes((prev) => ({ ...prev, ...msg.quotes }));
    } else if (msg.type === "status") {
      setTrading(msg.trading);
      setStatusReason(msg.reason);
    }
  }, []);

  const { send, status } = useRealtimeWs({
    url: WS_URL,
    onMessage,
    onAuthFailed: () => {
      window.location.href = "/login";
    },
  });
  useEffect(() => setWsStatus(status), [status]);

  // Mount: fetch watchlist + snapshot.
  useEffect(() => {
    void (async () => {
      const r1 = await fetch("/api/realtime/watchlist");
      if (!r1.ok) return;
      const { codes: initial } = (await r1.json()) as { codes: string[] };
      setCodes(initial);
      if (initial.length > 0) {
        const r2 = await fetch(`/api/realtime/snapshot?codes=${initial.join(",")}`);
        if (r2.ok) {
          const { quotes: snap } = (await r2.json()) as { quotes: Record<string, Quote> };
          setQuotes(snap ?? {});
        }
      }
    })();
  }, []);

  // Subscribe delta: send only codes not yet known to the server. Reset the
  // tracker on every (re)connect (status transits through "connecting" again)
  // so a stale `synced` set doesn't outlive a dropped subscription.
  const syncedRef = useRef<Set<string>>(new Set());
  const prevStatusRef = useRef<string>("connecting");
  useEffect(() => {
    const justConnected =
      status === "open" && prevStatusRef.current !== "open";
    if (justConnected) {
      syncedRef.current = new Set();
    }
    prevStatusRef.current = status;

    if (status === "open" && codes.length > 0) {
      const delta = codes.filter((c) => !syncedRef.current.has(c));
      if (delta.length > 0) {
        send({ action: "subscribe", codes: delta });
        for (const c of delta) syncedRef.current.add(c);
      }
    }
  }, [status, codes, send]);

  // Unsubscribe when removing a code
  const removeCode = async (code: string) => {
    const r = await fetch(`/api/realtime/watchlist/${code}`, { method: "DELETE" });
    if (!r.ok) {
      message.error("删除失败");
      return;
    }
    const { codes: next } = (await r.json()) as { codes: string[] };
    setCodes(next);
    send({ action: "unsubscribe", codes: [code] });
    syncedRef.current.delete(code);
  };

  // Add single code via Modal hit
  const addCode = async (code: string, name: string) => {
    const r = await fetch("/api/realtime/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    if (!r.ok) {
      const e = (await r.json().catch(() => ({}))) as { error?: string };
      message.error(e.error ?? "添加失败");
      return;
    }
    const { codes: next } = (await r.json()) as { codes: string[] };
    setCodes(next);
    setNameFallback((prev) => ({ ...prev, [code]: name }));
    // Subscribe delta handled by the effect above
    setAddOpen(false);
    setSearchQ("");
    setHits([]);
    message.success(`已添加 ${code}`);
  };

  // Use default Top-30 list
  const useDefaults = async () => {
    setSearching(true);
    try {
      const r = await fetch("/api/realtime/default-list");
      if (!r.ok) {
        message.error("获取默认列表失败");
        return;
      }
      const { codes: defaults } = (await r.json()) as { codes: string[] };
      // Merge: union of existing + defaults, dedup, cap at MAX_WATCHLIST.
      const merged = Array.from(new Set([...codes, ...defaults])).slice(0, MAX_WATCHLIST);
      // Persist any new codes to the server in one batch via the watchlist endpoint
      const toAdd = merged.filter((c) => !codes.includes(c));
      if (toAdd.length > 0) {
        const r2 = await fetch("/api/realtime/watchlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ codes: toAdd }),
        });
        if (!r2.ok) {
          const e = (await r2.json().catch(() => ({}))) as { error?: string };
          message.error(e.error ?? "保存默认列表失败");
          return;
        }
      }
      setCodes(merged);
      message.success(`已加载 ${defaults.length} 只默认股票`);
    } finally {
      setSearching(false);
    }
  };

  // Debounced search
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onSearch = (q: string) => {
    setSearchQ(q);
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (q.trim().length < 1) {
      setHits([]);
      return;
    }
    searchTimerRef.current = setTimeout(() => {
      void (async () => {
        const r = await fetch(`/api/stocks/search?q=${encodeURIComponent(q)}`);
        if (!r.ok) return;
        const data = (await r.json()) as { items: StockSearchHit[] };
        setHits(data.items ?? []);
      })();
    }, SEARCH_DEBOUNCE_MS);
  };

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          实时行情
        </Typography.Title>
        <Space>
          <Tag color={wsStatus === "open" ? "green" : wsStatus === "reconnecting" ? "orange" : "default"}>
            WS: {wsStatus}
          </Tag>
          <Button onClick={useDefaults} loading={searching}>
            使用 Top 30 默认关注
          </Button>
          <Button
            type="primary"
            onClick={() => setAddOpen(true)}
            disabled={codes.length >= MAX_WATCHLIST}
          >
            + 添加股票
          </Button>
        </Space>
      </Space>

      {!trading && statusReason ? (
        <Alert type="info" showIcon message={statusReason} description="自选股仍展示最近报价；交易时段开始后会自动恢复推送。" />
      ) : null}

      <Card size="small" title={`自选股 (${codes.length}/${MAX_WATCHLIST})`}>
        {codes.length === 0 ? (
          <Space direction="vertical">
            <Typography.Text type="secondary">还没有添加股票。</Typography.Text>
            <Space>
              <Button type="primary" onClick={() => setAddOpen(true)}>+ 添加股票</Button>
              <Button onClick={useDefaults} loading={searching}>使用 Top 30 默认关注</Button>
            </Space>
          </Space>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid #f0f0f0", color: "#666" }}>
                <th style={{ textAlign: "left", padding: "6px 8px" }}>代码</th>
                <th style={{ textAlign: "left", padding: "6px 8px" }}>名称</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>最新价</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>涨跌</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>涨跌幅</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>成交量</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>成交额</th>
                <th style={{ textAlign: "right", padding: "6px 8px" }}>时间</th>
                <th style={{ textAlign: "center", padding: "6px 8px" }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {codes.map((code) => (
                <RealtimeQuoteRow
                  key={code}
                  code={code}
                  nameFallback={nameFallback[code]}
                  quote={quotes[code]}
                  onRemove={() => removeCode(code)}
                />
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Modal
        title="添加股票"
        open={addOpen}
        onCancel={() => setAddOpen(false)}
        footer={null}
        destroyOnClose
      >
        <Input.Search
          placeholder="输入股票代码或名称"
          value={searchQ}
          onChange={(e) => onSearch(e.target.value)}
          autoFocus
        />
        <div style={{ marginTop: 12, maxHeight: 300, overflow: "auto" }}>
          {hits.map((h) => (
            <div
              key={h.code}
              style={{
                padding: "8px 4px",
                borderBottom: "1px solid #f0f0f0",
                cursor: "pointer",
                display: "flex",
                justifyContent: "space-between",
              }}
              onClick={() => addCode(h.code, h.name)}
            >
              <span>{h.code} {h.name}</span>
              <Tag>{h.market}</Tag>
            </div>
          ))}
        </div>
      </Modal>
    </Space>
  );
}
```

- [ ] **Step 4: 创建 `platform/src/app/(dashboard)/realtime/page.tsx`**

```typescript
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { RealtimePage } from "./RealtimePage";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("realtime:read")) redirect("/dashboard");
  return <RealtimePage />;
}
```

- [ ] **Step 5: 确认 `/api/stocks/search` 已存在 (from T5)**

```bash
ls /e/ToolDevelop/Stock/platform/src/app/api/stocks/search/
```

T5 already shipped `platform/src/app/api/stocks/search/route.ts`. No new work needed in this task. If `ls` shows the dir missing, fall back to creating a minimal route per T5's pattern and report it as a concern.

- [ ] **Step 6: tsc + 浏览器渲染验证**

```bash
cd platform && npx tsc --noEmit  # exit 0
```

启动 3 进程后访问 `http://localhost:9001/realtime`，验证：
- 表格出现（即使无报价，codes 列表也应在）
- 添加股票 Modal 可搜索
- WS 状态 tag 显示 `open` 或 `connecting`
- 非交易时段显示「非交易时段」Alert

- [ ] **Step 7: Commit**

```bash
git add platform/src/app/\(dashboard\)/realtime/ platform/src/lib/use-realtime-ws.ts platform/src/components/RealtimeQuoteRow.tsx
git commit -m "feat(realtime): /realtime page + WS client + quote row component"
```

---

### Task 7: dev 启动脚本 + E2E

**Files:**
- Modify: `platform/package.json` (新增 `dev:all` script + `concurrently` 依赖)

**前置安装：**
```bash
cd platform && npm install --save-dev concurrently --legacy-peer-deps
```

- [ ] **Step 1: 添加 `dev:all` script**

修改 `platform/package.json` `scripts`：

```json
"dev:all": "concurrently -n next,ws,py -c blue,green,yellow \"npm run dev\" \"npm run realtime\" \"python ../scripts/realtime_daemon.py\""
```

> Windows note: if `python` is not on PATH, replace with `py` or a full path. The daemon also has a benign `RequestsDependencyWarning` from `urllib3/chardet` on every startup — harmless.



- [ ] **Step 2: E2E curl 矩阵**

3 进程都起来后：

```bash
# 0. 登录拿 cookie
curl -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d @- <<EOF
{"username":"admin","password":"admin"}
EOF

# 1. watchlist 初始空
curl -b /tmp/c.txt http://localhost:9001/api/realtime/watchlist
# 预期：{"codes": []}

# 2. 添加 600000
curl -b /tmp/c.txt -X POST http://localhost:9001/api/realtime/watchlist \
  -H "Content-Type: application/json" -d '{"code":"600000"}'
# 预期：{"codes": ["600000"]}

# 3. 重复添加（幂等）
curl -b /tmp/c.txt -X POST http://localhost:9001/api/realtime/watchlist \
  -H "Content-Type: application/json" -d '{"code":"600000"}'
# 预期：{"codes": ["600000"]} (不重复)

# 4. 默认列表
curl -b /tmp/c.txt http://localhost:9001/api/realtime/default-list | python -c "import sys,json; d=json.loads(sys.stdin.read()); print('default count:', len(d['codes']))"
# 预期：30

# 5. 错误 code
curl -b /tmp/c.txt -X POST http://localhost:9001/api/realtime/watchlist \
  -H "Content-Type: application/json" -d '{"code":"abc"}' -w "\nSTATUS=%{http_code}\n"
# 预期：400

# 6. 删除
curl -b /tmp/c.txt -X DELETE http://localhost:9001/api/realtime/watchlist/600000
# 预期：{"codes": []}

# 7. 无 cookie 访问 watchlist
curl -X GET http://localhost:9001/api/realtime/watchlist -w "\nSTATUS=%{http_code}\n"
# 预期：401 (throw 抛 error, route.ts 没接住 → Next 默认 500 — 接受；Phase 10 处理)
```

**Phase 8 接受**：未登录访问返回 500（`requirePermission` 抛 Error，Next.js 渲染 500）。Phase 10 加统一错误中间件。

> Note: seed credentials are `admin / admin` (not `admin123`). Run `npm run prisma:seed` if the DB doesn't yet have the admin user, and ensure the admin row has the `realtime:read` permission (T1's seed.ts grants it).

- [ ] **Step 3: 浏览器手测**

启动 `npm run dev:all`，浏览器：
- 登录 → 进入 `/realtime`
- 默认空表格 + 添加按钮
- 点「+」搜索 `600000` → 点击 → 表格出现一行（即使无报价，code/name/--）
- 交易时段下，2-3 秒内 price/change/change_pct 应有数据填入
- 非交易时段下，banner 显示「非交易时段」，价格保持上一次的值
- WS 状态 tag 显示 `open`
- 杀掉 Node WS bridge (`kill <pid>`) → 状态 tag 变 `reconnecting` + orange → 重启后变回 `open`

- [ ] **Step 4: 修复发现的问题（视需要）**

任何测试失败的修复 + commit。

- [ ] **Step 5: 最终 commit**

如果 T7 期间无代码改动，跳过。如果加了 `dev:all` script：

```bash
git add platform/package.json
git commit -m "chore(realtime): add dev:all script to launch 3 processes via concurrently"
```

---

## Self-Review

**1. Spec 覆盖检查：**

| Spec 章节 | 对应 Task |
|---|---|
| 目标与范围 | All tasks |
| 系统架构（三进程） | T2 + T3 + T4 |
| Prisma UserWatchlist | T1 |
| 行情数据结构 + WS 协议 | T2 (Python) + T3 (TS types) + T4 (bridge) |
| 交易时段 | T2 (Python helper) + T4 (Node helper) |
| REST API（5 个 endpoint） | T5 |
| /realtime 前端 | T6 |
| WS 客户端重连 | T6 |
| 错误处理 | T4 (Python 重连) + T6 (前端重连) + T3 (auth) |
| 启动脚本 | T7 |
| 文件清单 | All tasks |
| 验证 | T7 |
| 风险 | T4 (Python retry) + T6 (off-hours UX) |

**2. 占位符扫描：** 已知存在的「测试」脚本（`realtime_protocol_test.py`）不进 git，是本地验证工具；不影响交付。其余无 TBD/TODO。

**3. 类型一致性：**
- `Quote` 在 `realtime-server/types.ts`（TS）+ Python dict 双重定义，T2/T3/T4/T5/T6 都引用
- `ClientMessage` / `ServerMessage` 同样
- `isTradingTime()` 在 `lib/is-trading-time.ts` (Node) + Python 函数同名同语义
- `requirePermission("realtime:read")` 已存在于 seed
- WS 协议 JSON 格式跨进程一致

**4. 已知风险与对策（已在 spec 列出，计划中体现）：**
- akshare 频率限制：单次拉全市场 + filter 比逐只快
- Python 进程崩溃：Node WS bridge 自动 10s 重连
- WS 客户端断连：1s/2s/4s/8s/max30s 指数退避
- 节假日：UI 显示「非交易日」即可（akshare 自动返回昨收）
- akshare 单次返回 5000 只已接受