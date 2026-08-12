# Phase 10c — 错误中间件 + 启动钩子 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 `requirePermission` 抛 generic Error 改为结构化 401/403；同时加 Next.js instrumentation 启动钩子让 `JobManager.start()` 真正生效。

**Architecture:** 中心化 typed errors + per-route `apiHandler()` wrapper + Next.js 15 stable `instrumentation.ts` boot hook。错误响应统一为 `{ error, code }` shape。

**Tech Stack:** Next.js 15.5.23 (instrumentation stable, 自动发现) + TypeScript 5 + 自有 `JobManager` 单例。

## Global Constraints

- **GC-1 错误响应 shape：** 所有结构化错误响应统一为 `{ error: string, code: string }`。HTTP status 由 code 派生。例：`{ error: "forbidden", code: "forbidden" }` → 403。
- **GC-2 错误 code 枚举：** `unauthorized` (401)、`forbidden` (403)、`bad_request` (400)、`not_found` (404)、`conflict` (409)、`internal` (500)。
- **GC-3 范围限定：** 错误中间件仅包装 Phase 10b 创建的 9 个新路由；Phase 8/10a 老路由不通过本阶段包装。
- **GC-4 instrumentation.ts 位置：** `platform/src/instrumentation.ts`（Next.js 15 自动发现）。`NEXT_RUNTIME === "nodejs"` 守卫避免 edge runtime 误调。
- **GC-5 单例保护：** `JobManager.getInstance().start()` 在 instrumentation 注册；`start()` 内部已 idempotent（`platform/src/lib/job-manager.ts:83-97`，`G.__jobManager.started` 守卫 + `interval.unref()`）。
- **GC-6 向后兼容：** Phase 10b 8 步 E2E 必须仍 8/8 PASS。老路由错误响应 shape 不变（继续 500 + 原始 message 文本）。
- **GC-7 不引入新依赖。** 仅使用现有 `@/lib/auth`、`@/lib/job-manager`、`@/lib/prisma`。
- **GC-8 不修改 Python 脚本**（本阶段仅修 Node/TS 部分）。
- **GC-9 不修改 Prisma schema。**
- **GC-10 不修改其他 phase 的代码**，例外：`middleware.ts` 是 401 响应的发出点，必须改为返回 `{ error, code }` shape 以保持 GC-1 一致性（1 行修改）。

---

## File Structure

**新建（2 个）：**
- `platform/src/lib/api-error.ts` — 错误类型 + apiHandler wrapper（~50 行）
- `platform/src/instrumentation.ts` — Next.js boot hook（~10 行）

**修改（11 个）：**
- `platform/src/lib/auth.ts` — `requirePermission` 改抛 typed errors（5 行内）
- `platform/src/middleware.ts` — 401 响应加 `code` 字段（1 行）
- 9 个 Phase 10b 路由文件（export function → wrapped const，每文件 1-3 行）

---

### Task 1: api-error.ts + auth.ts + middleware.ts 错误基建

**Files:**
- Create: `platform/src/lib/api-error.ts`
- Modify: `platform/src/lib/auth.ts:103-112`（`requirePermission` 函数体）
- Modify: `platform/src/middleware.ts:19`（401 响应）

**Interfaces:**
- Consumes: 无前置依赖（自包含）
- Produces:
  - `ApiError` 基类 + 5 个子类（Unauthorized/Forbidden/BadRequest/NotFound/Conflict）
  - `apiHandler<P>(h)` wrapper
  - 修改后的 `requirePermission(code): Promise<AuthUser>` 抛 `UnauthorizedError` / `ForbiddenError`
  - 修改后的 `middleware()` 401 响应为 `{ error: "unauthorized", code: "unauthorized" }`

- [ ] **Step 1: 创建 `platform/src/lib/api-error.ts`**

写入完整文件内容：

```typescript
import { NextRequest, NextResponse } from "next/server";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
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

type RouteContext<P = unknown> = { params: Promise<P> };
type Handler<P = unknown> = (
  req: NextRequest,
  ctx: RouteContext<P>,
) => Promise<NextResponse>;

export function apiHandler<P = unknown>(h: Handler<P>): Handler<P> {
  return async (req, ctx) => {
    try {
      return await h(req, ctx);
    } catch (e) {
      if (e instanceof ApiError) {
        return NextResponse.json(
          { error: e.message, code: e.code },
          { status: e.status },
        );
      }
      console.error("[api]", e);
      return NextResponse.json(
        { error: "internal", code: "internal" },
        { status: 500 },
      );
    }
  };
}
```

- [ ] **Step 2: 修改 `platform/src/lib/auth.ts` 让 `requirePermission` 抛 typed errors**

在文件顶部 import 区域（`import type { AuthUser } from "@/types/auth";` 之后）追加：

```typescript
import { UnauthorizedError, ForbiddenError } from "./api-error";
```

将 `requirePermission` 函数体（第 103-112 行）替换为：

```typescript
export async function requirePermission(code: string): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) {
    throw new UnauthorizedError();
  }
  if (!user.permissions.includes(code)) {
    throw new ForbiddenError(`missing permission: ${code}`);
  }
  return user;
}
```

函数签名保持 `Promise<AuthUser>`（已有 `return user`），调用方代码无需改。

- [ ] **Step 3: 修改 `platform/src/middleware.ts` 第 19 行 401 响应**

将：
```typescript
return NextResponse.json({ error: "unauthorized" }, { status: 401 });
```

改为：
```typescript
return NextResponse.json({ error: "unauthorized", code: "unauthorized" }, { status: 401 });
```

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0

- [ ] **Step 5: Commit**

```bash
cd platform
git add src/lib/api-error.ts src/lib/auth.ts src/middleware.ts
git commit -m "feat(errors): api-error types + apiHandler + middleware 401 shape (10c-T1)"
```

---

### Task 2: instrumentation.ts 启动钩子

**Files:**
- Create: `platform/src/instrumentation.ts`

**Interfaces:**
- Consumes: 现有 `JobManager.getInstance()` + `JobManager.start()`（`platform/src/lib/job-manager.ts:69-97`）
- Produces: Next.js 15 boot 时调用 `JobManager.start()`，注册 30s `tickScheduler` setInterval

- [ ] **Step 1: 创建 `platform/src/instrumentation.ts`**

写入完整文件内容：

```typescript
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { JobManager } = await import("@/lib/job-manager");
  JobManager.getInstance().start();
  console.log("[instrumentation] JobManager.start() registered at boot");
}
```

- [ ] **Step 2: 验证 Next.js 自动发现**

Run: `ls platform/src/instrumentation.ts && echo OK`
Expected: 输出 `OK`

Next.js 15 在 `src/instrumentation.ts` 路径下会自动调用 `register()`，无需 `next.config.js` 配置。

- [ ] **Step 3: 启动 dev server 验证 console 日志**

如果 dev server 已运行，先停掉：

Run: `cd platform && (lsof -ti:9001 2>/dev/null || true) | xargs -r kill -9 2>/dev/null; sleep 1`

启动 dev server（后台）：

Run: `cd platform && nohup npm run dev > /tmp/dev.log 2>&1 & echo "PID=$!"`

等待 8 秒让 server 启动：

Run: `sleep 8`

验证 console 日志：

Run: `grep -c "instrumentation.*JobManager.start() registered" /tmp/dev.log`
Expected: 输出 `1` 或更大（dev mode 重启时也会调用）

Run: `grep "instrumentation" /tmp/dev.log`
Expected: 包含 `[instrumentation] JobManager.start() registered at boot`

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0

- [ ] **Step 5: Commit**

```bash
cd platform
git add src/instrumentation.ts
git commit -m "feat(jobs): instrumentation.ts boot hook for JobManager.start() (10c-T2)"
```

---

### Task 3: 包装 3 个 admin 报告路由

**Files:**
- Modify: `platform/src/app/api/admin/reports/route.ts`（POST + GET）
- Modify: `platform/src/app/api/admin/reports/[id]/route.ts`（GET + PATCH + DELETE）
- Modify: `platform/src/app/api/admin/reports/[id]/run/route.ts`（POST）

**Interfaces:**
- Consumes: T1 的 `apiHandler<P>()` wrapper（来自 `@/lib/api-error`）
- Produces: 3 个 admin 路由文件 export 改为 `export const XXX = apiHandler<...>(...)`，requirePermission 抛 `ForbiddenError` 被自动映射为 403

**共同迁移模式：**

```typescript
// Before
export async function GET(req: NextRequest) { ... }

// After
export const GET = apiHandler(async (req: NextRequest) => { ... });
```

带 `[id]` params 的路由：

```typescript
// Before
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) { ... }

// After
export const GET = apiHandler<{ id: string }>(async (_req, { params }) => { ... });
```

- [ ] **Step 1: 修改 `platform/src/app/api/admin/reports/route.ts`**

在 import 区域追加：
```typescript
import { apiHandler } from "@/lib/api-error";
```

将 `export async function GET` 改为：
```typescript
export const GET = apiHandler(async (req: NextRequest) => {
```

将 `export async function POST` 改为：
```typescript
export const POST = apiHandler(async (req: NextRequest) => {
```

对应的函数体右括号 `}` 之前追加 `)` 以闭合 `apiHandler(async (...) => { ... })` 调用。完整文件结构示例（GET）：

```typescript
export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  // ... 原有函数体 ...
  return NextResponse.json({ jobs: ..., total });
});
```

POST 同理。

- [ ] **Step 2: 修改 `platform/src/app/api/admin/reports/[id]/route.ts`**

在 import 区域追加：
```typescript
import { apiHandler } from "@/lib/api-error";
```

将 `export async function GET(_req, { params }: { params: Promise<{ id: string }> })` 改为：
```typescript
export const GET = apiHandler<{ id: string }>(async (_req, { params }) => {
```

PATCH 和 DELETE 同模式。函数体末尾追加 `)` 闭合。

- [ ] **Step 3: 修改 `platform/src/app/api/admin/reports/[id]/run/route.ts`**

在 import 区域追加：
```typescript
import { apiHandler } from "@/lib/api-error";
```

将 `export async function POST(req: NextRequest)` 改为：
```typescript
export const POST = apiHandler(async (req: NextRequest) => {
```

函数体末尾追加 `)` 闭合。

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0

- [ ] **Step 5: 验证包装生效（curl 403 测试）**

确保 dev server 在跑（Task 2 已启动）。

Viewer 调 admin POST：
```bash
curl -s -b /tmp/c-viewer.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  -d '{"type":"market_summary","cron":"0 9 * * *","params":{}}' \
  -w "\nHTTP %{http_code}\n"
```
Expected: HTTP `403` + body 包含 `code":"forbidden"`

Viewer 调 admin GET：
```bash
curl -s -b /tmp/c-viewer.txt http://localhost:9001/api/admin/reports -w "\nHTTP %{http_code}\n"
```
Expected: HTTP `403` + body 包含 `code":"forbidden"`

Admin 调 admin POST（基线，验证没破坏老路径）：
```bash
curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  -d '{"type":"market_summary","cron":"0 9 * * *","params":{}}' \
  -w "\nHTTP %{http_code}\n"
```
Expected: HTTP `201`

如果 admin POST 也返回 403，检查 cookie 是否过期（`cat /tmp/c-admin.txt | grep sp_session`），重新登录：`curl -s -c /tmp/c-admin.txt -X POST http://localhost:9001/api/auth/login -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'`

测试完后清理（admin 创建的报告）：
```bash
# 列出并删除刚创建的调度
for id in $(curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports?limit=10" | python -c "import sys,json; [print(r['id']) for r in json.load(sys.stdin)['jobs'] if r.get('cron')=='0 9 * * *']"); do
  curl -s -b /tmp/c-admin.txt -X DELETE "http://localhost:9001/api/admin/reports/$id" -o /dev/null -w "deleted $id\n"
done
```

- [ ] **Step 6: Commit**

```bash
cd platform
git add src/app/api/admin/reports/route.ts src/app/api/admin/reports/\[id\]/route.ts src/app/api/admin/reports/\[id\]/run/route.ts
git commit -m "feat(reports): wrap admin routes with apiHandler (10c-T3)"
```

---

### Task 4: 包装 3 个 user 报告路由

**Files:**
- Modify: `platform/src/app/api/reports/route.ts`（GET）
- Modify: `platform/src/app/api/reports/[id]/route.ts`（GET）
- Modify: `platform/src/app/api/reports/[id]/download/route.ts`（GET）

**Interfaces:**
- Consumes: T1 的 `apiHandler<P>()` wrapper
- Produces: 3 个 user 路由 export 改为 wrapped const

迁移模式同 Task 3。

- [ ] **Step 1: 修改 `platform/src/app/api/reports/route.ts`**

在 import 区域追加：
```typescript
import { apiHandler } from "@/lib/api-error";
```

将 `export async function GET(req: NextRequest)` 改为：
```typescript
export const GET = apiHandler(async (req: NextRequest) => {
```

函数体末尾追加 `)` 闭合。

- [ ] **Step 2: 修改 `platform/src/app/api/reports/[id]/route.ts`**

在 import 区域追加：
```typescript
import { apiHandler } from "@/lib/api-error";
```

将 `export async function GET(_req, { params }: { params: Promise<{ id: string }> })` 改为：
```typescript
export const GET = apiHandler<{ id: string }>(async (_req, { params }) => {
```

函数体末尾追加 `)` 闭合。

- [ ] **Step 3: 修改 `platform/src/app/api/reports/[id]/download/route.ts`**

在 import 区域追加：
```typescript
import { apiHandler } from "@/lib/api-error";
```

将 `export async function GET(req, { params }: { params: Promise<{ id: string }> })` 改为：
```typescript
export const GET = apiHandler<{ id: string }>(async (req, { params }) => {
```

函数体末尾追加 `)` 闭合。

注意：download 路由函数体末尾返回 `new NextResponse(stream as any, ...)`，保持原样，仅外层加 `apiHandler(...)` 包装。

- [ ] **Step 4: tsc check**

Run: `cd platform && npx tsc --noEmit`
Expected: exit 0

- [ ] **Step 5: 验证包装生效（curl 200/403/401 测试）**

确保 dev server 在跑。

Viewer 调 user GET（应有权限）：
```bash
curl -s -b /tmp/c-viewer.txt http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
```
Expected: HTTP `200`

未登录调 user GET（middleware 拦截）：
```bash
curl -s http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
```
Expected: HTTP `401` + body 包含 `code":"unauthorized"`（Task 1 §3 验证）

Admin 调 user GET（应有权限）：
```bash
curl -s -b /tmp/c-admin.txt http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
```
Expected: HTTP `200`

- [ ] **Step 6: Commit**

```bash
cd platform
git add src/app/api/reports/route.ts src/app/api/reports/\[id\]/route.ts src/app/api/reports/\[id\]/download/route.ts
git commit -m "feat(reports): wrap user routes with apiHandler (10c-T4)"
```

---

### Task 5: 完整验证矩阵 + build + E2E 重跑

**Files:**
- 无（仅运行验证步骤）

**Interfaces:**
- Consumes: T1-T4 全部产物
- Produces: 12 项验证全 PASS 的报告

- [ ] **Step 1: §6 验证项 1-3（admin 403 路径）**

```bash
# 测试 1: viewer → POST /api/admin/reports
curl -s -b /tmp/c-viewer.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" -d '{"type":"market_summary","cron":"0 9 * * *","params":{}}' \
  -w "\nHTTP %{http_code}\n"
# 期望: HTTP 403 + body {"error":"missing permission: report:config","code":"forbidden"}

# 测试 2: viewer → POST /api/admin/reports/[id]/run
ADMIN_ID=$(curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports?limit=1" | python -c "import sys,json; print(json.load(sys.stdin)['jobs'][0]['id'])")
curl -s -b /tmp/c-viewer.txt -X POST "http://localhost:9001/api/admin/reports/$ADMIN_ID/run" \
  -w "\nHTTP %{http_code}\n"
# 期望: HTTP 403 + body {"error":"missing permission: report:config","code":"forbidden"}

# 测试 3: viewer → GET /api/admin/reports
curl -s -b /tmp/c-viewer.txt http://localhost:9001/api/admin/reports -w "\nHTTP %{http_code}\n"
# 期望: HTTP 403 + body {"error":"missing permission: report:config","code":"forbidden"}
```

全部必须 HTTP 403。

- [ ] **Step 2: §6 验证项 4-6（user 路径 + middleware 401）**

```bash
# 测试 4: viewer → GET /api/reports（应有 report:export）
curl -s -b /tmp/c-viewer.txt http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
# 期望: HTTP 200

# 测试 5: 未登录 → GET /api/reports（middleware 401）
curl -s http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
# 期望: HTTP 401 + body {"error":"unauthorized","code":"unauthorized"}

# 测试 6: admin → GET /api/reports
curl -s -b /tmp/c-admin.txt http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
# 期望: HTTP 200
```

- [ ] **Step 3: §6 验证项 7（未知异常 → 500 internal）**

注入临时 throw 测试：

Run:
```bash
# 临时改 reports route 触发 Error
sed -i.bak 's|await requirePermission("report:export");|await requirePermission("report:export");\n  throw new Error("test 500");|' platform/src/app/api/reports/route.ts
sleep 2  # 等 Next.js HMR
curl -s -b /tmp/c-admin.txt http://localhost:9001/api/reports -w "\nHTTP %{http_code}\n"
# 期望: HTTP 500 + body {"error":"internal","code":"internal"}
```

恢复：
```bash
mv platform/src/app/api/reports/route.ts.bak platform/src/app/api/reports/route.ts
sleep 2
```

- [ ] **Step 4: §6 验证项 8（启动日志）**

如果 Task 2 已验证过则跳过；否则重启 dev server 后 grep 日志：

```bash
grep "instrumentation" /tmp/dev.log
# 期望: 包含 [instrumentation] JobManager.start() registered at boot
```

- [ ] **Step 5: §6 验证项 9（cron 90s 自动触发）**

确保 dev server 在跑（T2 启动的进程仍在）。

```bash
# 创建 cron=每分钟的调度
ADMIN_RESP=$(curl -s -b /tmp/c-admin.txt -X POST http://localhost:9001/api/admin/reports \
  -H "Content-Type: application/json" \
  -d '{"type":"market_summary","cron":"* * * * *","params":{}}')
echo "$ADMIN_RESP"
SCHEDULE_ID=$(echo "$ADMIN_RESP" | python -c "import sys,json; print(json.load(sys.stdin)['job']['id'])")
echo "Schedule ID: $SCHEDULE_ID"

# 等待 90s
sleep 90

# 查 status
curl -s -b /tmp/c-admin.txt "http://localhost:9001/api/admin/reports/$SCHEDULE_ID"
# 期望: status="done"（无需手动 /run）
```

清理：
```bash
curl -s -b /tmp/c-admin.txt -X DELETE "http://localhost:9001/api/admin/reports/$SCHEDULE_ID" -w "deleted\n"
```

- [ ] **Step 6: §6 验证项 10-11（tsc + build）**

```bash
cd platform && npx tsc --noEmit
# 期望: exit 0

cd platform && npm run build
# 期望: exit 0
```

- [ ] **Step 7: §6 验证项 12（重跑 Phase 10b E2E）**

```bash
bash scripts/e2e-phase10b.sh
# 期望: 8/8 PASS（具体看脚本输出）
```

- [ ] **Step 8: 最终 commit（如有验证期小改动）**

如果 Step 5/7 期间没有任何代码改动则跳过。否则：

```bash
git status --short
# 预期: 无 Modified（已 commit 干净）
```

如果有未提交改动：

```bash
cd platform
git add -A
git commit -m "chore(10c): verification cleanup"
```

---

## Self-Review

### 1. Spec coverage

| Spec 节 | Task |
|---|---|
| GC-1/2 错误 shape + code | T1（api-error.ts + middleware.ts） |
| GC-3 仅包装 Phase 10b 9 路由 | T3（admin 3）+ T4（user 3）= 6 文件？Wait：spec 算 9 个 method 但只有 6 个文件 |

修正：Phase 10b 共 6 个 route 文件，每个文件 1-3 个 method（GET/POST/PATCH/DELETE），合计 9 个 HTTP method。T3 + T4 覆盖全部 6 个文件 / 9 个 method ✓

| §2 api-error.ts | T1 |
| §3 requirePermission | T1 |
| §4 9 路由迁移 | T3 + T4 |
| §5 instrumentation.ts | T2 |
| §6 验证矩阵 12 项 | T5 |
| GC-6 向后兼容（Phase 10b E2E） | T5 Step 7 |

### 2. Placeholder scan

- "TBD" / "TODO" / "FIXME" / "implement later": 0 个 ✓
- "add appropriate error handling" / "handle edge cases": 0 个 ✓
- "Similar to Task N" 重复引用: 仅 T3 开头说明"共同迁移模式"，T4 复述；无代码块复制粘贴 ✓
- 步骤缺少代码块: T3/T4 步骤有完整代码示例 ✓

### 3. Type consistency

- `ApiError.status: number, code: string, message: string` 在 T1 定义，T1/T2/T3/T4 路由 wrap 后 `instanceof ApiError` 检测 → `{error, code}` JSON 输出 ✓
- `apiHandler<P = unknown>(h: Handler<P>): Handler<P>` 签名在 T1 定义，T3/T4 直接使用，无需泛型时省略（默认 `<P = unknown>`）✓
- `requirePermission(code): Promise<AuthUser>` 签名保持不变，T1 改 throw 类型不破坏 T3/T4 调用 ✓
- `JobManager.getInstance().start()` 签名在 T2 使用，与 `job-manager.ts:69-97` 一致 ✓

### 4. Risks identified during writing

1. **T3 Step 5 admin POST 基线测试**：cookie 可能过期，需 fallback 重新登录。已在步骤内说明。
2. **T5 Step 3 临时 throw 测试**：用 sed 注入 + mv 还原；若 Next.js HMR 触发异常可能导致其他请求失败。测试时独立运行。
3. **T5 Step 5 cron 触发**：依赖 T2 instrumentation 已生效；若 T5 单独跑而 T2 未跑，cron 不会触发。Plan 中已说明需 dev server 在跑。
4. **T5 Step 7 E2E 脚本可能因 Python 环境/PDF 字体缺失失败**：若失败，先排查 Phase 10b T2 已记录的"字体文件未入库"问题，与本阶段无关。
5. **middleware.ts 修改影响范围**：仅 1 行，401 响应 shape 加 `code` 字段，老路由未登录访问仍 401，仅 JSON 多一个 key；如有外部消费者依赖精确 shape，可能 break。本项目无此消费者。

---

> **Plan complete.** 5 tasks total. Subagent-Driven (推荐) or Inline Execution?