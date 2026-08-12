# Phase 10c — 错误中间件 + 启动钩子 设计规范

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 把 `requirePermission` 抛 generic Error 导致的 500 改为结构化 401/403，同时加 Next.js instrumentation 启动钩子让 `JobManager.start()` 真正生效。

**Architecture:** 中心化错误类型 + per-route wrapper + Next.js 15 stable boot hook。错误响应统一为 `{ error, code }` shape（保持现状 + 加 `code` 字段）。

**Tech Stack:** Next.js 15.5.23 (instrumentation stable) + TypeScript 5 + 自有 `JobManager` 单例。

---

## 背景

Phase 10b 整分支审查发现两个阻塞/不完整问题：

1. **9 个新 API 路由 + Phase 8 路由均存在 `requirePermission` 抛 generic Error → 500**。spec §7.13 明确 defer 到本阶段。
2. **`JobManager.start()` 从未被调用**——`platform/src/lib/job-manager.ts:83` 定义了 `start()`（注册 30s `tickScheduler` setInterval），但 `grep -r "JobManager.getInstance" platform/src/` 返回 0 调用者，cron-based 调度永远停在 `pending`。T8 E2E 用手动 `/run` 路径绕过。

Phase 10c 修复这两项。3 个 follow-up（#108/.xlsx 孤儿、#111/screener schema 对齐、#112/path-traversal）按用户决定 deferred 到下个 phase。

---

## Global Constraints

- **GC-1 错误响应 shape：** 所有结构化错误响应统一为 `{ error: string, code: string }`。HTTP status 由 code 派生。例：`{ error: "forbidden", code: "forbidden" }` → 403。
- **GC-2 错误 code 枚举：** `unauthorized` (401)、`forbidden` (403)、`bad_request` (400)、`not_found` (404)、`conflict` (409)、`internal` (500)。
- **GC-3 范围限定：** 错误中间件仅包装 Phase 10b 创建的 9 个新路由；Phase 8/10a 老路由**不**改。如需扩展到全量路由，另起 phase。
- **GC-4 instrumentation.ts 位置：** `platform/src/instrumentation.ts`（Next.js 15 自动发现）。`NEXT_RUNTIME === "nodejs"` 守卫避免 edge runtime 误调。
- **GC-5 单例保护：** `JobManager.getInstance().start()` 在 instrumentation 注册，且 start() 内部需 idempotent（已有：`platform/src/lib/job-manager.ts` setInterval 幂等）。多 worker 多进程下每个进程独立 register，setInterval 各自跑（接受此行为，因为只是重复触发同一查表）。
- **GC-6 向后兼容：** Phase 10b 8 步 E2E 必须仍 8/8 PASS。老路由错误响应 shape 不变（继续 500 + 原始 message）。
- **GC-7 不引入新依赖。** 仅使用现有 `@/lib/auth`、`@/lib/job-manager`、`@/lib/prisma`。
- **GC-8 不修改 Python 脚本**（Phase 10c 仅修 Node/TS 部分）。
- **GC-9 不修改 Prisma schema。**
- **GC-10 不修改其他 phase 的代码**（Phase 5/8/10a 路由不被动到）。例外：`middleware.ts` 是 401 响应的发出点，必须改为返回 `{ error, code }` shape 以保持 GC-1 一致性。改动仅 1 行。

---

## §1 架构

```
┌─────────────────────────────────────────────────────────────────┐
│              Next.js 15 process                                 │
│                                                                 │
│   instrumentation.ts (boot, once per process)                  │
│      └─→ register() → JobManager.getInstance().start()         │
│                          └─→ setInterval(tickScheduler, 30s)  │
│                                                                 │
│   Request lifecycle:                                           │
│      middleware.ts (cookie session)                            │
│         └─→ /api/* route handler                              │
│               └─→ apiHandler() wrapper (NEW)                  │
│                     ├─→ requirePermission() throws typed error │
│                     │     ├─ UnauthorizedError → 401          │
│                     │     └─ ForbiddenError    → 403          │
│                     ├─→ user code (existing)                  │
│                     └─→ catch all → InternalError → 500       │
└─────────────────────────────────────────────────────────────────┘
```

错误类仅在 `apiHandler()` 中映射到 HTTP；路由代码只管抛。

---

## §2 错误中间件 — `platform/src/lib/api-error.ts`（新建）

### 类型层次

```typescript
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export class UnauthorizedError extends ApiError {
  constructor(message = "unauthorized") {
    super(401, "unauthorized", message);
    this.name = "UnauthorizedError";
  }
}

export class ForbiddenError extends ApiError {
  constructor(message = "forbidden") {
    super(403, "forbidden", message);
    this.name = "ForbiddenError";
  }
}

export class BadRequestError extends ApiError {
  constructor(message = "bad request") {
    super(400, "bad_request", message);
    this.name = "BadRequestError";
  }
}

export class NotFoundError extends ApiError {
  constructor(message = "not found") {
    super(404, "not_found", message);
    this.name = "NotFoundError";
  }
}

export class ConflictError extends ApiError {
  constructor(message = "conflict") {
    super(409, "conflict", message);
    this.name = "ConflictError";
  }
}
```

### Wrapper

```typescript
import { NextRequest, NextResponse } from "next/server";

type RouteContext<P = unknown> = { params: Promise<P> };
type Handler<P = unknown> = (req: NextRequest, ctx: RouteContext<P>) => Promise<NextResponse>;

export function apiHandler<P = unknown>(h: Handler<P>): Handler<P> {
  return async (req, ctx) => {
    try {
      return await h(req, ctx);
    } catch (e) {
      if (e instanceof ApiError) {
        return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
      }
      console.error("[api]", e);
      return NextResponse.json(
        { error: "internal", code: "internal" },
        { status: 500 }
      );
    }
  };
}
```

### 设计要点

- **不**重写 `Error` 构造链；`ApiError` 继承自 `Error`，`instanceof` 检测安全。
- **不**导出全局错误处理器（避免污染），由 route 显式 wrap。
- `apiHandler` 对 params 类型泛型化，兼容 Next.js 15 `params: Promise<{ id: string }>` 签名。
- 未知异常 → `console.error` 留痕 + 500（不泄露内部细节）。

---

## §3 `requirePermission` 迁移 — 修改 `platform/src/lib/auth.ts`

**当前行为**（按 Phase 10b 实施后）：
```typescript
export async function requirePermission(code: string) {
  const user = await getCurrentUser();
  if (!user) throw new Error("unauthorized");        // ← middleware 拦截, 不应到达
  if (!user.permissions.includes(code)) throw new Error("forbidden: missing permission " + code);
}
```

**目标行为：**
```typescript
import { UnauthorizedError, ForbiddenError } from "./api-error";

export async function requirePermission(code: string) {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();          // ← 改为 typed
  if (!user.permissions.includes(code)) throw new ForbiddenError(`missing permission: ${code}`);
}
```

**不修改** `getCurrentUser`（Phase 1/10a 共享）。未登录分支已被 `middleware.ts` 拦截返回 401，理论上 `UnauthorizedError` 路径不触发，但保留以防御 middleware 漏配。

**签名不变**：`Promise<void>`，调用方代码无需改。

### `middleware.ts` 同步修改（1 行）

当前 `platform/src/middleware.ts:19` 返回 `{ error: "unauthorized" }`，缺 `code` 字段，违反 GC-1。改为：

```typescript
return NextResponse.json({ error: "unauthorized", code: "unauthorized" }, { status: 401 });
```

这是为保持所有 401 响应 shape 一致所必需。Phase 8 路由（未包装 apiHandler）也走 middleware，未登录时仍 401 shape 一致。

### 受影响范围

`requirePermission` 被以下路由调用（Phase 10b 9 路由 + 老路由）：
- Phase 10b 9 路由：用 `apiHandler()` 包装后，新错误自动映射到 401/403
- Phase 8/10a 老路由：未包装，仍走 Next.js 默认 500 处理；message 略变（"missing permission: X" vs "forbidden: missing permission X"）

老路由的 500 行为 spec §7.13 已明确 defer，**不**在本阶段修复。message 变化属于次要差异（如需严格兼容可调整 message 文本，本 spec 不强制）。

---

## §4 Phase 10b 9 路由迁移 — 9 个文件改 1 行

每个 `route.ts` 把 exported function 改为 wrapped const。**功能不变**，仅加 error 处理。

### 文件清单

| 文件 | 方法 |
|---|---|
| `platform/src/app/api/admin/reports/route.ts` | POST, GET |
| `platform/src/app/api/admin/reports/[id]/route.ts` | GET, PATCH, DELETE |
| `platform/src/app/api/admin/reports/[id]/run/route.ts` | POST |
| `platform/src/app/api/reports/route.ts` | GET |
| `platform/src/app/api/reports/[id]/route.ts` | GET |
| `platform/src/app/api/reports/[id]/download/route.ts` | GET |

### 迁移模式

```typescript
// Before
export async function POST(req: NextRequest) {
  await requirePermission("report:config");
  ...
}

// After
export const POST = apiHandler<{ /* route params type */ }>(async (req, ctx) => {
  await requirePermission("report:config");
  ...
});
```

对于无 params 的路由（`/api/admin/reports`、`/api/reports`），`apiHandler()` 不传泛型即可。

### 兼容性

- `apiHandler` 的返回类型仍为 `Promise<NextResponse>`，Next.js 路由文件接受 const export。
- 路由函数体不变，调用方代码不变。
- 已通过的 Phase 10b curl 矩阵（11 admin + 9 user = 20 项）必须仍 PASS。

---

## §5 instrumentation.ts — `platform/src/instrumentation.ts`（新建）

### 文件内容

```typescript
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { JobManager } = await import("@/lib/job-manager");
  JobManager.getInstance().start();
  console.log("[instrumentation] JobManager.start() registered at boot");
}
```

### 行为细节

- **Next.js 15 自动发现** `platform/src/instrumentation.ts`，**不**需要 `next.config.js` `experimental.instrumentationHook: true`（已在 Next 15 stable）。
- **`NEXT_RUNTIME` 守卫**：Next.js 在 build 期间会调用一次 `register()`，此时可能处于非 nodejs runtime；守卫跳过非 nodejs 调用。
- **动态 `import("@/lib/job-manager")`**：避免 build 时拉入 Node-only 代码（如 child_process）污染 edge bundle。
- **多 worker**：Next.js dev 默认单 worker；production `next start` 也单进程。多个进程（PM2 cluster）下每个进程独立 start，setInterval 各自跑——这是接受的行为，因为 JobManager 单例内 `tickScheduler` 只查 `status="pending"` 行，多 worker 重复触发同一 job 由 Prisma 唯一约束 + status 状态机保护。
- **`start()` idempotency**：`platform/src/lib/job-manager.ts:83` 实现检查 `this.timer` 已存在则跳过（确认：setInterval 返回的 timer handle 已被保存）。

### 不做的事

- 不调用 Python 行情守护进程（WS bridge 独立进程，由 `npm run dev:all` 的 concurrently 启动）
- 不连接数据库 warmup（Prisma lazy connect 已 OK）
- 不创建全局 error boundary（Next.js App Router 已有 `error.tsx` 机制，与本 spec 无关）

---

## §6 验证矩阵

每项必须 PASS 才视为完成。

| # | 场景 | 期望 | 验证方式 |
|---|---|---|---|
| 1 | viewer 调 `POST /api/admin/reports` | 403 `{error:"missing permission: report:config",code:"forbidden"}` | curl |
| 2 | viewer 调 `POST /api/admin/reports/[id]/run` | 403 同上 | curl |
| 3 | viewer 调 `GET /api/admin/reports` | 403 同上 | curl |
| 4 | viewer 调 `GET /api/reports` | 200 (有 `report:export` 权限) | curl |
| 5 | 未登录 调 `GET /api/reports` | 401 `{error:"unauthorized",code:"unauthorized"}` (middleware 拦截) | curl 无 cookie |
| 6 | admin 正常路径 | 200 + 正确响应 | curl |
| 7 | 未知异常 → 抛 Error | 500 `{error:"internal",code:"internal"}` | 临时 throw 测试（plan 中说明） |
| 8 | 启动 dev server | console 出现 `[instrumentation] JobManager.start() registered at boot` | 启动日志 |
| 9 | 创建 cron 每分钟调度 | 90s 内 status 自动变 done（无需手动 /run） | curl 创建 + sleep 90 + GET |
| 10 | `npx tsc --noEmit` | exit 0 | shell |
| 11 | `cd platform && npm run build` | exit 0 | shell |
| 12 | 重跑 `scripts/e2e-phase10b.sh` | 8/8 PASS | shell |

---

## §7 文件清单

### 新建（2 个）

- `platform/src/lib/api-error.ts` (~50 行)
- `platform/src/instrumentation.ts` (~10 行)

### 修改（11 个）

- `platform/src/lib/auth.ts` (requirePermission 改抛 typed errors, 5 行内)
- `platform/src/middleware.ts` (401 响应加 `code: "unauthorized"` 字段, 1 行)
- 9 个 Phase 10b route 文件 (export 改 wrapped const, 每文件 1-3 行)

### 不修改

- 任何 Phase 5/8/10a 路由
- 任何 Phase 10b Python 脚本
- 任何 Prisma schema / migration
- 任何 `next.config.js` / `package.json`

---

## §8 接受标准

1. §6 验证矩阵 12 项全 PASS
2. 错误响应 shape 严格遵循 `{ error, code }`，无额外字段
3. 老 API 路由行为不变（仍是 500 + 原始 message 类型）；不引入新错误类型到老路由
4. `JobManager.start()` 在 dev server 启动 5s 内被调用（看 console 日志）
5. cron-scheduled 报告 90s 内自动 status=done，无需人工干预
6. 提交历史清晰：每个 task 一个 commit，commit message 反映任务边界

---

## §9 风险与已知限制

1. **多 worker 重复触发**：`next start` 单进程安全；PM2 cluster 模式下每个进程独立 start，cron tick 各跑各的——可接受，因为 JobManager 内部已用 status state machine 防重。
2. **`apiHandler` 包装遗漏**：Phase 10b 9 个路由必须**全部** wrap。漏一个会导致该路由仍 500。plan 中用 grep 验证。
3. **`requirePermission` 改动影响其他路由**：所有调用 `requirePermission` 的路由 message 文本略变。如 Phase 8/10a 有 E2E 测试依赖精确文本，会 break。Phase 8/10a E2E 是手测 curl，无自动化断言；本期可接受。
4. **build-time register 调用**：Next.js 在 `next build` 时会调用 `register()`，但此时无 DB 连接；`JobManager.getInstance().start()` 内部 `tickScheduler` 只是注册 setInterval，不立即查 DB，故安全。
5. **未登录分支**：spec §1 架构图标注 "middleware 拦截 401"，但 `requirePermission` 内部仍保留 `UnauthorizedError` throw 作为防御。若 middleware 配错路由，未登录仍 401 而非 500。

---

## §10 不在本阶段做

- 全量包装老路由（Phase 10d+）
- requirePermission 之外的 auth.ts 改动（如密码重置流程的错误处理）
- #108 screener_result .xlsx 孤儿清理（独立 follow-up）
- #111 screener_result query schema 对齐（独立 follow-up）
- #112 download path-traversal 防护（独立 follow-up）
- Phase 10b 9 路由以外的路由错误响应改造
- 全局 `error.tsx` / `not-found.tsx` UI 改造

---

> **Spec complete and saved.** Ready for user review, then transition to writing-plans.