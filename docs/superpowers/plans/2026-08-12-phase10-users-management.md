# Phase 10a — 用户管理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 给 admin 一个管理用户的 UI (`/users`) + 给所有用户一个自助资料页 (`/me`)。无 schema 改动。9 个 API 端点 + 4 个页面/组件。

**Architecture:** 两条独立子路由。Admin 路由用 `requirePermission("admin:user")` 抛错 → 500（Phase 8 现状，Phase 10c 再收敛）；自服务路由用 `getCurrentUser()` null → 结构化 401。复用既有 `GET /api/auth/me`，新增 `PATCH /api/auth/me` + `POST /api/auth/me/password`。

**Tech Stack:** Next.js 15 App Router · Prisma 5 · bcryptjs · antd 5 · TypeScript 5.6 · MySQL 5.7

## Global Constraints

- **路径**：所有 `platform/src/app/**`；新建 `api/admin/users` 与 `api/auth/me/password` 路径严格按本计划。
- **无 schema 改动**：复用 Phase 1 的 `User` / `UserRole` / `Session` / `Role` / `Permission` 表。
- **无新 npm 包**：使用已有的 `bcryptjs` / `@prisma/client` / `antd` / `@ant-design/icons`。
- **鉴权**：`/users` 路由 server component 用 `requirePermission("admin:user")`（无权限 `redirect("/dashboard")`）；`/me` 路由用 `getCurrentUser()`（null `redirect("/login")`）。
- **API 错误模式**：`/api/admin/*` 沿用 Phase 8（throw → 500）；`/api/auth/me/*` 用结构化 401。**业务保护错误（用户名重复 / 删除自己 / 当前密码错误等）必须 try/catch 返回 400 `{error}`**，不走 throw。
- **种子数据**：`admin / admin` 已 seed。本 phase 默认 admin 已是种子用户。`researcher` / `viewer` 角色存在但无默认用户。
- **响应格式**：所有 API 成功响应为 `NextResponse.json({...})`，业务错误为 `NextResponse.json({error: "..."}, {status: 400})`。
- **bcrypt rounds**：`bcrypt.hash(password, 10)`，与 Phase 1 seed 一致。
- **范围**：仅 User CRUD + 自服务；**不做 Role / Permission CRUD、审计日志、邮件重置密码、错误中间件（Phase 10c）**。
- **环境**：Windows + Git-Bash。`netstat -ano | grep :PORT` + `taskkill //F //PID` 用于杀进程（如需重启 dev server）。`pkill -f` 对 tsx-spawned node 无效。

---

### Task 1: Admin 用户列表 + 角色 API + 只读 `/users` 页

**Files:**
- Create: `platform/src/app/api/admin/roles/route.ts`
- Create: `platform/src/app/api/admin/users/route.ts` (GET handler only)
- Create: `platform/src/app/(dashboard)/users/page.tsx`
- Create: `platform/src/app/(dashboard)/users/UsersPage.tsx`

**Interfaces:**
- Consumes: `requirePermission`, `getUserPermissions`, `prisma`, antd `Table`/`Card`/`Tag`/`Button`/`Select`
- Produces:
  - `GET /api/admin/roles` → `{roles: [{code, name}]}`
  - `GET /api/admin/users` → `{users: [{id, username, displayName, email, isActive, createdAt, roles}]}`
  - `<UsersPage />` 渲染只读表格 + 「+ 新建用户」占位按钮（disabled，提示「即将支持」）

- [ ] **Step 1: 创建 `platform/src/app/api/admin/roles/route.ts`**

```typescript
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  await requirePermission("admin:user");
  const roles = await prisma.role.findMany({
    select: { code: true, name: true },
    orderBy: { id: "asc" }
  });
  return NextResponse.json({ roles });
}
```

- [ ] **Step 2: 创建 `platform/src/app/api/admin/users/route.ts`（仅 GET）**

```typescript
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

export async function GET() {
  await requirePermission("admin:user");
  const users = await prisma.user.findMany({
    select: {
      id: true,
      username: true,
      displayName: true,
      email: true,
      isActive: true,
      createdAt: true,
      roles: { select: { role: { select: { code: true } } } }
    },
    orderBy: { id: "asc" }
  });
  return NextResponse.json({
    users: users.map(u => ({
      id: u.id,
      username: u.username,
      displayName: u.displayName,
      email: u.email,
      isActive: u.isActive,
      createdAt: u.createdAt.toISOString(),
      roles: u.roles.map(r => r.role.code)
    }))
  });
}
```

- [ ] **Step 3: tsc 验证**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit
echo "EXIT=$?"
```

预期 `EXIT=0`。

- [ ] **Step 4: dev server 启动并 curl 验证**

```bash
# 启 dev server（后台）
cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
# 等 Next.js 编译（通常 5-15s）
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done

# 登录 admin
curl -s -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'

# 测 GET /api/admin/roles
curl -s -b /tmp/c.txt http://localhost:9001/api/admin/roles | python -m json.tool
# 预期：{"roles": [{"code":"admin","name":"管理员"}, {"code":"researcher","name":"研究员"}, {"code":"viewer","name":"访客"}]}

# 测 GET /api/admin/users
curl -s -b /tmp/c.txt http://localhost:9001/api/admin/users | python -m json.tool
# 预期：{"users": [{"id":1, "username":"admin", ..., "roles":["admin"]}]}
```

预期：两个 endpoint 都返回 200 + 正确 JSON。

- [ ] **Step 5: 创建 `platform/src/app/(dashboard)/users/page.tsx`（server component）**

```typescript
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { UsersPage } from "./UsersPage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!user.permissions.includes("admin:user")) redirect("/dashboard");
  return <UsersPage />;
}
```

注：`requirePermission` 抛错而非返回 null，与 `redirect` 模式不兼容。Server component 这里直接走 `getCurrentUser` + 权限码数组检查（与 `getCurrentUser` 已经在 `AuthUser.permissions` 里返回的逻辑一致）。

- [ ] **Step 6: 创建 `platform/src/app/(dashboard)/users/UsersPage.tsx`（只读）**

```tsx
"use client";
import { useEffect, useState } from "react";
import { Button, Card, Select, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";

interface UserRow {
  id: number;
  username: string;
  displayName: string | null;
  email: string | null;
  isActive: boolean;
  createdAt: string;
  roles: string[];
}

type StatusFilter = "active" | "disabled" | "all";

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StatusFilter>("all");

  useEffect(() => {
    void (async () => {
      const r = await fetch("/api/admin/users");
      if (!r.ok) {
        message.error("加载用户列表失败");
        setLoading(false);
        return;
      }
      const { users } = (await r.json()) as { users: UserRow[] };
      setUsers(users);
      setLoading(false);
    })();
  }, []);

  const filtered = users.filter((u) =>
    filter === "all" ? true : filter === "active" ? u.isActive : !u.isActive
  );

  const columns: ColumnsType<UserRow> = [
    { title: "用户名", dataIndex: "username", key: "username" },
    { title: "displayName", dataIndex: "displayName", key: "displayName", render: (v) => v ?? "—" },
    { title: "email", dataIndex: "email", key: "email", render: (v) => v ?? "—" },
    {
      title: "状态",
      dataIndex: "isActive",
      key: "isActive",
      render: (v: boolean) => (
        <Tag color={v ? "green" : "default"}>{v ? "active" : "disabled"}</Tag>
      )
    },
    {
      title: "角色",
      dataIndex: "roles",
      key: "roles",
      render: (rs: string[]) => (
        <Space size={4}>
          {rs.map((r) => (
            <Tag key={r} color="blue">{r}</Tag>
          ))}
        </Space>
      )
    },
    {
      title: "操作",
      key: "actions",
      render: () => <Typography.Text type="secondary">—</Typography.Text>
    }
  ];

  return (
    <Card
      title="用户管理"
      extra={
        <Space>
          <Select
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "全部" },
              { value: "active", label: "active" },
              { value: "disabled", label: "disabled" }
            ]}
            style={{ width: 120 }}
          />
          <Button type="primary" disabled>+ 新建用户 (T2)</Button>
        </Space>
      }
    >
      <Table
        rowKey="id"
        loading={loading}
        dataSource={filtered}
        columns={columns}
        pagination={false}
      />
    </Card>
  );
}
```

- [ ] **Step 7: tsc + 浏览器检查**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit
echo "EXIT=$?"
```

预期 `EXIT=0`。打开 `http://localhost:9001/users`（admin 登录后）应能看到 admin 一行。

- [ ] **Step 8: 杀 dev server + commit**

```bash
# 杀 dev server
PID=$(cat /tmp/dev.pid)
netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid

git add platform/src/app/api/admin/roles/route.ts \
        platform/src/app/api/admin/users/route.ts \
        "platform/src/app/(dashboard)/users/page.tsx" \
        "platform/src/app/(dashboard)/users/UsersPage.tsx"
git commit -m "feat(users): admin /users page (read-only) + GET /api/admin/users + GET /api/admin/roles"
```

---

### Task 2: Admin 创建 + 编辑用户 (POST + PATCH + Modal)

**Files:**
- Modify: `platform/src/app/api/admin/users/route.ts` (add POST handler)
- Create: `platform/src/app/api/admin/users/[id]/route.ts` (PATCH only)
- Create: `platform/src/app/(dashboard)/users/UserFormModal.tsx`
- Modify: `platform/src/app/(dashboard)/users/UsersPage.tsx` (wire Modal)

**Interfaces:**
- Consumes: `hashPassword` (from `@/lib/password`), `prisma`, antd `Form`/`Input`/`Modal`/`Switch`/`Checkbox`/`message`
- Produces:
  - `POST /api/admin/users` accepts `{username, password, displayName?, email?, roles: string[]}` → creates user + UserRole links
  - `PATCH /api/admin/users/[id]` accepts `{displayName?, email?, isActive?, roles?}` → updates user + UserRole links

- [ ] **Step 1: 给 `platform/src/app/api/admin/users/route.ts` 加 POST handler**

在文件末尾追加：

```typescript
import { hashPassword } from "@/lib/password";

const USERNAME_RE = /^[a-zA-Z0-9_]{3,32}$/;

export async function POST(req: NextRequest) {
  await requirePermission("admin:user");
  const body = (await req.json().catch(() => null)) as {
    username?: string;
    password?: string;
    displayName?: string | null;
    email?: string | null;
    roles?: string[];
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if (typeof body.username !== "string" || !USERNAME_RE.test(body.username)) {
    return NextResponse.json({ error: "username must match /^[a-zA-Z0-9_]{3,32}$/" }, { status: 400 });
  }
  if (typeof body.password !== "string" || body.password.length < 6) {
    return NextResponse.json({ error: "password length >= 6" }, { status: 400 });
  }
  if (!Array.isArray(body.roles) || body.roles.length === 0) {
    return NextResponse.json({ error: "roles must be non-empty array" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { username: body.username } });
  if (existing) {
    return NextResponse.json({ error: "username already exists" }, { status: 400 });
  }

  const validRoles = await prisma.role.findMany({
    where: { code: { in: body.roles } },
    select: { id: true, code: true }
  });
  if (validRoles.length !== body.roles.length) {
    return NextResponse.json({ error: "unknown role code" }, { status: 400 });
  }

  const passwordHash = await hashPassword(body.password);
  const user = await prisma.user.create({
    data: {
      username: body.username,
      passwordHash,
      displayName: body.displayName ?? null,
      email: body.email ?? null,
      roles: {
        create: validRoles.map(r => ({ roleId: r.id }))
      }
    },
    select: {
      id: true, username: true, displayName: true, email: true,
      isActive: true, createdAt: true,
      roles: { select: { role: { select: { code: true } } } }
    }
  });

  return NextResponse.json({
    users: [user].map(u => ({
      id: u.id, username: u.username, displayName: u.displayName, email: u.email,
      isActive: u.isActive, createdAt: u.createdAt.toISOString(),
      roles: u.roles.map(r => r.role.code)
    }))
  });
}
```

并把文件顶部 import 行更新为：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";

export const runtime = "nodejs";
```

- [ ] **Step 2: 创建 `platform/src/app/api/admin/users/[id]/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

interface Params { params: Promise<{ id: string }> }

export async function PATCH(req: NextRequest, ctx: Params) {
  const me = await requirePermission("admin:user");
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as {
    username?: unknown;
    password?: unknown;
    displayName?: string | null;
    email?: string | null;
    isActive?: boolean;
    roles?: string[];
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if ("username" in body && body.username !== undefined) {
    return NextResponse.json({ error: "username immutable" }, { status: 400 });
  }
  if ("password" in body && body.password !== undefined) {
    return NextResponse.json({ error: "use /password endpoint" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({
    where: { id },
    include: { roles: true }
  });
  if (!existing) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const data: {
    displayName?: string | null;
    email?: string | null;
    isActive?: boolean;
  } = {};
  if ("displayName" in body) data.displayName = body.displayName;
  if ("email" in body) {
    if (body.email !== null && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.email)) {
      return NextResponse.json({ error: "invalid email" }, { status: 400 });
    }
    data.email = body.email;
  }
  if (typeof body.isActive === "boolean") data.isActive = body.isActive;

  if (Array.isArray(body.roles)) {
    const validRoles = await prisma.role.findMany({
      where: { code: { in: body.roles } },
      select: { id: true }
    });
    if (validRoles.length !== body.roles.length) {
      return NextResponse.json({ error: "unknown role code" }, { status: 400 });
    }
    await prisma.$transaction([
      prisma.userRole.deleteMany({ where: { userId: id } }),
      prisma.user.update({
        where: { id },
        data: {
          ...data,
          roles: { create: validRoles.map(r => ({ roleId: r.id })) }
        }
      })
    ]);
  } else if (Object.keys(data).length > 0) {
    await prisma.user.update({ where: { id }, data });
  }

  const updated = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true, username: true, displayName: true, email: true,
      isActive: true, createdAt: true,
      roles: { select: { role: { select: { code: true } } } }
    }
  });
  if (!updated) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }
  return NextResponse.json({
    user: {
      id: updated.id, username: updated.username, displayName: updated.displayName,
      email: updated.email, isActive: updated.isActive,
      createdAt: updated.createdAt.toISOString(),
      roles: updated.roles.map(r => r.role.code)
    }
  });
}
```

- [ ] **Step 3: tsc + curl 验证**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"

# 启 dev server
cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done

curl -s -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'

# POST 创建 alice
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/admin/users \
  -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"初始密码","displayName":"Alice","email":"alice@example.com","roles":["researcher"]}' \
  | python -m json.tool
# 预期：{"users": [{"id":2, "username":"alice", ..., "roles":["researcher"]}]}

# 重复创建（应 400）
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/admin/users \
  -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"x","roles":["viewer"]}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"error":"username already exists"} STATUS=400

# PATCH 改 alice role
curl -s -b /tmp/c.txt -X PATCH http://localhost:9001/api/admin/users/2 \
  -H "Content-Type: application/json" \
  -d '{"roles":["viewer"]}' \
  | python -m json.tool
# 预期：{"user": {"id":2, ..., "roles":["viewer"]}}

# PATCH 改 username（应 400）
curl -s -b /tmp/c.txt -X PATCH http://localhost:9001/api/admin/users/2 \
  -H "Content-Type: application/json" \
  -d '{"username":"alice2"}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"error":"username immutable"} STATUS=400

# 杀 server
netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

预期：所有 curl 符合预期，TSC exit 0。

- [ ] **Step 4: 创建 `platform/src/app/(dashboard)/users/UserFormModal.tsx`**

```tsx
"use client";
import { useEffect, useState } from "react";
import { Checkbox, Form, Input, Modal, Switch, message } from "antd";

export interface UserFormValues {
  username: string;
  password?: string;
  displayName?: string | null;
  email?: string | null;
  isActive?: boolean;
  roles: string[];
}

interface Role { code: string; name: string }

interface Props {
  open: boolean;
  mode: "create" | "edit";
  initial?: Partial<UserFormValues> & { id?: number };
  onCancel: () => void;
  onSaved: () => void;
}

export function UserFormModal({ open, mode, initial, onCancel, onSaved }: Props) {
  const [form] = Form.useForm<UserFormValues>();
  const [roles, setRoles] = useState<Role[]>([]);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      const r = await fetch("/api/admin/roles");
      if (r.ok) {
        const { roles } = (await r.json()) as { roles: Role[] };
        setRoles(roles);
      }
    })();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (mode === "create") {
      form.resetFields();
      form.setFieldsValue({ isActive: true, roles: ["viewer"] });
    } else {
      form.setFieldsValue({
        displayName: initial?.displayName ?? null,
        email: initial?.email ?? null,
        isActive: initial?.isActive ?? true,
        roles: initial?.roles ?? []
      });
    }
  }, [open, mode, initial, form]);

  async function onOk() {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSubmitting(true);
    try {
      const url = mode === "create"
        ? "/api/admin/users"
        : `/api/admin/users/${initial?.id}`;
      const method = mode === "create" ? "POST" : "PATCH";
      const body: Record<string, unknown> = {
        displayName: values.displayName ?? null,
        email: values.email ?? null,
        roles: values.roles
      };
      if (mode === "create") {
        body.username = values.username;
        body.password = values.password;
        body.isActive = values.isActive ?? true;
      } else {
        body.isActive = values.isActive;
      }
      const r = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        message.error(e.error ?? `${mode} 失败`);
        return;
      }
      message.success(mode === "create" ? "已创建" : "已保存");
      onSaved();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal
      open={open}
      title={mode === "create" ? "新建用户" : "编辑用户"}
      onCancel={onCancel}
      onOk={onOk}
      confirmLoading={submitting}
      destroyOnClose
      okText="保存"
      cancelText="取消"
    >
      <Form form={form} layout="vertical">
        {mode === "create" ? (
          <>
            <Form.Item
              name="username"
              label="用户名"
              rules={[
                { required: true, message: "用户名必填" },
                { pattern: /^[a-zA-Z0-9_]{3,32}$/, message: "3-32 字母数字下划线" }
              ]}
            >
              <Input placeholder="alice" />
            </Form.Item>
            <Form.Item
              name="password"
              label="初始密码"
              rules={[
                { required: true, message: "密码必填" },
                { min: 6, message: "至少 6 位" }
              ]}
            >
              <Input.Password placeholder="至少 6 位" />
            </Form.Item>
            <Form.Item name="isActive" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </>
        ) : null}
        <Form.Item name="displayName" label="displayName">
          <Input placeholder="可选" />
        </Form.Item>
        <Form.Item
          name="email"
          label="email"
          rules={[
            {
              validator: (_, v) =>
                !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)
                  ? Promise.resolve()
                  : Promise.reject(new Error("邮箱格式不合法"))
            }
          ]}
        >
          <Input placeholder="可选" />
        </Form.Item>
        <Form.Item
          name="roles"
          label="角色"
          rules={[{ required: true, message: "至少一个角色" }]}
        >
          <Checkbox.Group>
            {roles.map(r => (
              <Checkbox key={r.code} value={r.code}>{r.name} ({r.code})</Checkbox>
            ))}
          </Checkbox.Group>
        </Form.Item>
      </Form>
    </Modal>
  );
}
```

- [ ] **Step 5: 改 `UsersPage.tsx` 接入 Modal**

把 T1 Step 6 创建的 `UsersPage.tsx` 替换为（修改部分用注释 `# CHANGED` 标出）：

```tsx
"use client";
import { useEffect, useState } from "react";
import { Button, Card, Popconfirm, Select, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { UserFormModal, type UserFormValues } from "./UserFormModal";  // CHANGED

interface UserRow {
  id: number;
  username: string;
  displayName: string | null;
  email: string | null;
  isActive: boolean;
  createdAt: string;
  roles: string[];
}

type StatusFilter = "active" | "disabled" | "all";

export function UsersPage() {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [modalOpen, setModalOpen] = useState(false);  // CHANGED
  const [modalMode, setModalMode] = useState<"create" | "edit">("create");  // CHANGED
  const [modalInitial, setModalInitial] = useState<UserRow | undefined>();  // CHANGED

  const loadUsers = async () => {  // CHANGED: extracted
    setLoading(true);
    const r = await fetch("/api/admin/users");
    if (!r.ok) {
      message.error("加载用户列表失败");
      setLoading(false);
      return;
    }
    const { users } = (await r.json()) as { users: UserRow[] };
    setUsers(users);
    setLoading(false);
  };

  useEffect(() => { void loadUsers(); }, []);  // CHANGED

  const filtered = users.filter((u) =>
    filter === "all" ? true : filter === "active" ? u.isActive : !u.isActive
  );

  const columns: ColumnsType<UserRow> = [
    { title: "用户名", dataIndex: "username", key: "username" },
    { title: "displayName", dataIndex: "displayName", key: "displayName", render: (v) => v ?? "—" },
    { title: "email", dataIndex: "email", key: "email", render: (v) => v ?? "—" },
    {
      title: "状态",
      dataIndex: "isActive",
      key: "isActive",
      render: (v: boolean) => (
        <Tag color={v ? "green" : "default"}>{v ? "active" : "disabled"}</Tag>
      )
    },
    {
      title: "角色",
      dataIndex: "roles",
      key: "roles",
      render: (rs: string[]) => (
        <Space size={4}>
          {rs.map((r) => (
            <Tag key={r} color="blue">{r}</Tag>
          ))}
        </Space>
      )
    },
    {
      title: "操作",
      key: "actions",
      render: (_, row) => (  // CHANGED
        <Space>
          <a onClick={() => {
            setModalMode("edit");
            setModalInitial(row);
            setModalOpen(true);
          }}>编辑</a>
          {/* T3 将插入：重置密码 / 删除 */}
        </Space>
      )
    }
  ];

  return (
    <Card
      title="用户管理"
      extra={
        <Space>
          <Select
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: "全部" },
              { value: "active", label: "active" },
              { value: "disabled", label: "disabled" }
            ]}
            style={{ width: 120 }}
          />
          <Button type="primary" onClick={() => {  // CHANGED
            setModalMode("create");
            setModalInitial(undefined);
            setModalOpen(true);
          }}>+ 新建用户</Button>
        </Space>
      }
    >
      <Table
        rowKey="id"
        loading={loading}
        dataSource={filtered}
        columns={columns}
        pagination={false}
      />
      <UserFormModal  // CHANGED
        open={modalOpen}
        mode={modalMode}
        initial={modalInitial as (Partial<UserFormValues> & { id?: number }) | undefined}
        onCancel={() => setModalOpen(false)}
        onSaved={() => { setModalOpen(false); void loadUsers(); }}
      />
    </Card>
  );
}
```

- [ ] **Step 6: tsc + 浏览器手测**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"

cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done
echo "DEV_READY"
```

浏览器登录 admin → `/users` → 「+ 新建用户」打开 Modal → 填 alice / 初始密码 / 勾 researcher → 保存 → 表格出现 alice 行。再点 alice 行的「编辑」→ 改 role 为 viewer → 保存 → 验证 role tags 更新。

```bash
netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

- [ ] **Step 7: Commit**

```bash
git add platform/src/app/api/admin/users/route.ts \
        "platform/src/app/api/admin/users/[id]/route.ts" \
        "platform/src/app/(dashboard)/users/UserFormModal.tsx" \
        "platform/src/app/(dashboard)/users/UsersPage.tsx"
git commit -m "feat(users): admin create + edit user (POST + PATCH + Modal)"
```

---

### Task 3: Admin 行操作 (isActive Switch + 重置密码 + 删除)

**Files:**
- Create: `platform/src/app/api/admin/users/[id]/password/route.ts`
- Modify: `platform/src/app/api/admin/users/[id]/route.ts` (add DELETE handler)
- Modify: `platform/src/app/(dashboard)/users/UsersPage.tsx` (wire Switch + reset Modal + delete Popconfirm)

**Interfaces:**
- Consumes: `hashPassword`, `prisma`, antd `Switch`/`Modal`/`Input`/`Popconfirm`/`message`
- Produces:
  - `POST /api/admin/users/[id]/password` body `{password}` → updates `passwordHash`
  - `DELETE /api/admin/users/[id]` → cascade-deletes user (业务保护: 不能删自己 / 不能删最后一个有 `admin:user` 权限的用户)

- [ ] **Step 1: 创建 `platform/src/app/api/admin/users/[id]/password/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";

export const runtime = "nodejs";

interface Params { params: Promise<{ id: string }> }

export async function POST(req: NextRequest, ctx: Params) {
  await requirePermission("admin:user");
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { password?: string } | null;
  if (!body || typeof body.password !== "string" || body.password.length < 6) {
    return NextResponse.json({ error: "password length >= 6" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const passwordHash = await hashPassword(body.password);
  await prisma.user.update({ where: { id }, data: { passwordHash } });
  return NextResponse.json({ ok: true });
}
```

- [ ] **Step 2: 给 `[id]/route.ts` 加 DELETE handler**

在文件顶部 import 块增加：

```typescript
import { getCurrentUser } from "@/lib/auth";
```

并在 PATCH 后追加：

```typescript
export async function DELETE(_req: NextRequest, ctx: Params) {
  const me = await requirePermission("admin:user");
  const { id: idStr } = await ctx.params;
  const id = Number(idStr);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  if (id === me.id) {
    return NextResponse.json({ error: "cannot delete self" }, { status: 400 });
  }

  const target = await prisma.user.findUnique({
    where: { id },
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } }
  });
  if (!target) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const targetIsAdmin = target.roles.some(ur =>
    ur.role.permissions.some(rp => rp.permission.code === "admin:user")
  );
  if (targetIsAdmin) {
    const adminUserIds = await prisma.userRole.findMany({
      where: { role: { permissions: { some: { permission: { code: "admin:user" } } } } },
      select: { userId: true }
    });
    const adminIds = new Set(adminUserIds.map(ur => ur.userId));
    if (adminIds.size === 1 && adminIds.has(id)) {
      return NextResponse.json({ error: "last admin" }, { status: 400 });
    }
  }

  await prisma.user.delete({ where: { id } });
  return NextResponse.json({ deleted: true, id });
}
```

- [ ] **Step 3: tsc + curl 验证**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"

cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done

curl -s -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'

# POST /password 重置 alice
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/admin/users/2/password \
  -H "Content-Type: application/json" -d '{"password":"新密码456"}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"ok":true} STATUS=200

# DELETE admin 自己（应 400）
curl -s -b /tmp/c.txt -X DELETE http://localhost:9001/api/admin/users/1 \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"error":"cannot delete self"} STATUS=400

# DELETE 唯一 admin（业务保护通过 self 检查阻止）

# DELETE alice
curl -s -b /tmp/c.txt -X DELETE http://localhost:9001/api/admin/users/2 \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"deleted":true,"id":2} STATUS=200

netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

预期：所有 curl 符合预期。

- [ ] **Step 4: 改 `UsersPage.tsx` 接入行操作**

把 T2 Step 5 的 `UsersPage.tsx` 中「操作」列的 `render: (_, row) => ...` 部分扩展为：

```tsx
import { Button, Card, Modal, Popconfirm, Select, Space, Switch, Table, Tag, Typography, message } from "antd";  // CHANGED
import { useState } from "react";  // CHANGED: ensure useState imported
```

（其余 import 不变）

在组件顶部、`loadUsers` 后追加：

```tsx
const [resetOpen, setResetOpen] = useState(false);  // CHANGED
const [resetTarget, setResetTarget] = useState<UserRow | undefined>();  // CHANGED
const [resetPassword, setResetPassword] = useState("");  // CHANGED

async function toggleActive(row: UserRow, nextActive: boolean) {  // CHANGED
  const r = await fetch(`/api/admin/users/${row.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isActive: nextActive })
  });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as { error?: string };
    message.error(e.error ?? "切换失败");
    return;
  }
  await loadUsers();
}

async function submitReset() {  // CHANGED
  if (!resetTarget) return;
  if (resetPassword.length < 6) {
    message.error("密码至少 6 位");
    return;
  }
  const r = await fetch(`/api/admin/users/${resetTarget.id}/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: resetPassword })
  });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as { error?: string };
    message.error(e.error ?? "重置失败");
    return;
  }
  message.success("密码已重置");
  setResetOpen(false);
  setResetPassword("");
}

async function deleteUser(row: UserRow) {  // CHANGED
  const r = await fetch(`/api/admin/users/${row.id}`, { method: "DELETE" });
  if (!r.ok) {
    const e = (await r.json().catch(() => ({}))) as { error?: string };
    message.error(e.error ?? "删除失败");
    return;
  }
  message.success(`已删除 ${row.username}`);
  await loadUsers();
}
```

把「操作」列的 `render` 替换为：

```tsx
{
  title: "操作",
  key: "actions",
  render: (_, row) => (
    <Space>
      <Switch
        size="small"
        checked={row.isActive}
        onChange={(checked) => void toggleActive(row, checked)}
      />
      <a onClick={() => {
        setModalMode("edit");
        setModalInitial(row);
        setModalOpen(true);
      }}>编辑</a>
      <a onClick={() => {
        setResetTarget(row);
        setResetPassword("");
        setResetOpen(true);
      }}>重置密码</a>
      <Popconfirm
        title={`确认删除 ${row.username}？`}
        description="该操作不可恢复，将级联删除 session / user_role / watchlist"
        onConfirm={() => void deleteUser(row)}
        okText="确认删除"
        okButtonProps={{ danger: true }}
        cancelText="取消"
      >
        <a style={{ color: "#cf1322" }}>删除</a>
      </Popconfirm>
    </Space>
  )
}
```

并在 `</Card>` 之前追加 Reset 密码 Modal：

```tsx
<Modal
  open={resetOpen}
  title={`重置 ${resetTarget?.username ?? ""} 的密码`}
  onCancel={() => setResetOpen(false)}
  onOk={submitReset}
  okText="重置"
  cancelText="取消"
>
  <Typography.Paragraph type="secondary">
    直接覆盖目标用户密码，不需要旧密码。
  </Typography.Paragraph>
  <Input.Password
    value={resetPassword}
    onChange={(e) => setResetPassword(e.target.value)}
    placeholder="新密码（≥ 6 位）"
  />
</Modal>
```

- [ ] **Step 5: tsc + 浏览器手测**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"

cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done
echo "DEV_READY"
```

浏览器手测（admin）：
- `/users` → 创建 alice (researcher)
- 点 alice 行的 Switch → 状态变 disabled
- 再点 Switch → 状态变 active
- 点「编辑」→ 改 displayName → 保存
- 点「重置密码」→ 输入新密码 → 验证 alice 可用新密码登录（登出 → /api/auth/login）
- 点「删除」→ 弹 Popconfirm → 确认 → alice 行消失
- 尝试删除 admin 自己（无 Switch 操作，但若 API 直接调用应失败）

```bash
netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

- [ ] **Step 6: Commit**

```bash
git add platform/src/app/api/admin/users/\[id\]/password/route.ts \
        "platform/src/app/api/admin/users/[id]/route.ts" \
        "platform/src/app/(dashboard)/users/UsersPage.tsx"
git commit -m "feat(users): admin row actions (isActive Switch + reset password + delete)"
```

---

### Task 4: 自服务 `/me` 资料页 + PATCH /api/auth/me + POST /api/auth/me/password

**Files:**
- Modify: `platform/src/app/api/auth/me/route.ts` (add PATCH handler)
- Create: `platform/src/app/api/auth/me/password/route.ts`
- Create: `platform/src/app/me/page.tsx`
- Create: `platform/src/app/me/MePage.tsx`

**Interfaces:**
- Consumes: `getCurrentUser`, `hashPassword`, `verifyPassword`, `prisma`, antd `Form`/`Input`/`Card`/`Descriptions`/`message`
- Produces:
  - `PATCH /api/auth/me` body `{displayName?, email?}` → updates own profile (null → 结构化 401)
  - `POST /api/auth/me/password` body `{currentPassword, newPassword}` → 验证旧密 + 更新 + cascade delete sessions
  - `<MePage />` 顶部 info + 基本资料表单 + 改密表单

- [ ] **Step 1: 给 `platform/src/app/api/auth/me/route.ts` 加 PATCH handler**

替换文件内容为：

```typescript
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export async function GET() {
  const user = await getCurrentUser();
  return NextResponse.json({ user });
}

export async function PATCH(req: NextRequest) {
  const me = await getCurrentUser();
  if (!me) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    username?: unknown;
    displayName?: string | null;
    email?: string | null;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if ("username" in body && body.username !== undefined) {
    return NextResponse.json({ error: "username immutable" }, { status: 400 });
  }

  const data: { displayName?: string | null; email?: string | null } = {};
  if ("displayName" in body) data.displayName = body.displayName;
  if ("email" in body) {
    if (body.email !== null && !EMAIL_RE.test(body.email)) {
      return NextResponse.json({ error: "invalid email" }, { status: 400 });
    }
    data.email = body.email;
  }

  if (Object.keys(data).length > 0) {
    await prisma.user.update({ where: { id: me.id }, data });
  }

  const updated = await prisma.user.findUnique({
    where: { id: me.id },
    select: { id: true, username: true, displayName: true, email: true }
  });
  if (!updated) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const { permissions, roles } = await import("@/lib/auth").then(m =>
    m.getUserPermissions(updated.id)
  );
  return NextResponse.json({
    user: {
      id: updated.id,
      username: updated.username,
      displayName: updated.displayName,
      email: updated.email,
      permissions,
      roles
    }
  });
}
```

注：用动态 import 避免循环依赖；性能可接受（仅在更新后调用一次）。

- [ ] **Step 2: 创建 `platform/src/app/api/auth/me/password/route.ts`**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { hashPassword, verifyPassword } from "@/lib/password";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const me = await getCurrentUser();
  if (!me) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const body = (await req.json().catch(() => null)) as {
    currentPassword?: string;
    newPassword?: string;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }
  if (typeof body.currentPassword !== "string" || body.currentPassword.length === 0) {
    return NextResponse.json({ error: "currentPassword required" }, { status: 400 });
  }
  if (typeof body.newPassword !== "string" || body.newPassword.length < 6) {
    return NextResponse.json({ error: "newPassword length >= 6" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: me.id } });
  if (!user) {
    return NextResponse.json({ error: "user not found" }, { status: 404 });
  }

  const ok = await verifyPassword(body.currentPassword, user.passwordHash);
  if (!ok) {
    return NextResponse.json({ error: "currentPassword incorrect" }, { status: 400 });
  }

  const passwordHash = await hashPassword(body.newPassword);
  await prisma.$transaction([
    prisma.user.update({ where: { id: me.id }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { userId: me.id } })
  ]);

  return NextResponse.json({ ok: true });
}
```

- [ ] **Step 3: tsc + curl 验证**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"

cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done

curl -s -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'

# PATCH /api/auth/me
curl -s -b /tmp/c.txt -X PATCH http://localhost:9001/api/auth/me \
  -H "Content-Type: application/json" -d '{"displayName":"新管理员","email":"admin@example.com"}' \
  | python -m json.tool
# 预期：{"user": {"id":1, "displayName":"新管理员", "email":"admin@example.com", ...}}

# PATCH email 非法
curl -s -b /tmp/c.txt -X PATCH http://localhost:9001/api/auth/me \
  -H "Content-Type: application/json" -d '{"email":"bad"}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"error":"invalid email"} STATUS=400

# POST /api/auth/me/password 错密码
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/auth/me/password \
  -H "Content-Type: application/json" -d '{"currentPassword":"wrong","newPassword":"newpw99"}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"error":"currentPassword incorrect"} STATUS=400

# POST /api/auth/me/password 正确
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/auth/me/password \
  -H "Content-Type: application/json" -d '{"currentPassword":"admin","newPassword":"newpw99"}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：{"ok":true} STATUS=200

# 旧 cookie 应被踢（再访问 /api/admin/users 应 500/redirect）
curl -s -b /tmp/c.txt -o /dev/null -w "STATUS=%{http_code}\n" http://localhost:9001/api/admin/users
# 预期：500（session 已 cascade 删，requirePermission 抛错）

# 新密码应能登录
curl -s -c /tmp/c2.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"newpw99"}' \
  -w "\nSTATUS=%{http_code}\n"
# 预期：200（Set-Cookie）

netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

预期：所有 curl 符合预期。

- [ ] **Step 4: 创建 `platform/src/app/me/page.tsx`（server component）**

```typescript
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { MePage } from "./MePage";

export const dynamic = "force-dynamic";

export default async function Page() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return <MePage user={user} />;
}
```

- [ ] **Step 5: 创建 `platform/src/app/me/MePage.tsx`**

```tsx
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Card, Col, Descriptions, Form, Input, Row, Space, Typography, message
} from "antd";
import type { AuthUser } from "@/types/auth";

interface Props { user: AuthUser }

export function MePage({ user }: Props) {
  const router = useRouter();
  const [profileForm] = Form.useForm<{ displayName?: string; email?: string }>();
  const [pwForm] = Form.useForm<{ currentPassword: string; newPassword: string; confirm: string }>();
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPw, setSavingPw] = useState(false);

  async function saveProfile() {
    const v = await profileForm.validateFields().catch(() => null);
    if (!v) return;
    setSavingProfile(true);
    try {
      const r = await fetch("/api/auth/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displayName: v.displayName ?? null, email: v.email ?? null })
      });
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        message.error(e.error ?? "保存失败");
        return;
      }
      message.success("资料已保存");
      router.refresh();
    } finally {
      setSavingProfile(false);
    }
  }

  async function changePassword() {
    const v = await pwForm.validateFields().catch(() => null);
    if (!v) return;
    if (v.newPassword !== v.confirm) {
      message.error("新密码两次输入不一致");
      return;
    }
    setSavingPw(true);
    try {
      const r = await fetch("/api/auth/me/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: v.currentPassword, newPassword: v.newPassword })
      });
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        message.error(e.error ?? "修改失败");
        return;
      }
      message.success("密码已修改，请重新登录");
      pwForm.resetFields();
      setTimeout(() => router.push("/login"), 1500);
    } finally {
      setSavingPw(false);
    }
  }

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>个人资料</Typography.Title>

      <Card size="small" title="账户信息">
        <Descriptions column={1} size="small">
          <Descriptions.Item label="用户名">{user.username}</Descriptions.Item>
          <Descriptions.Item label="displayName">{user.displayName ?? "—"}</Descriptions.Item>
          <Descriptions.Item label="角色">
            <Space size={4}>
              {user.roles.map(r => (
                <span key={r} style={{ background: "#e6f4ff", color: "#1677ff", padding: "2px 8px", borderRadius: 4 }}>{r}</span>
              ))}
            </Space>
          </Descriptions.Item>
        </Descriptions>
      </Card>

      <Row gutter={16}>
        <Col xs={24} md={12}>
          <Card size="small" title="基本资料">
            <Form
              form={profileForm}
              layout="vertical"
              initialValues={{ displayName: user.displayName ?? "", email: "" }}
            >
              <Form.Item name="displayName" label="displayName">
                <Input placeholder="可选" />
              </Form.Item>
              <Form.Item
                name="email"
                label="email"
                rules={[{
                  validator: (_, v) =>
                    !v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)
                      ? Promise.resolve()
                      : Promise.reject(new Error("邮箱格式不合法"))
                }]}
              >
                <Input placeholder="可选" />
              </Form.Item>
              <Form.Item>
                <button onClick={saveProfile} disabled={savingProfile} style={{ padding: "4px 16px", cursor: "pointer" }}>
                  {savingProfile ? "保存中..." : "保存"}
                </button>
              </Form.Item>
            </Form>
          </Card>
        </Col>
        <Col xs={24} md={12}>
          <Card size="small" title="修改密码">
            <Form form={pwForm} layout="vertical">
              <Form.Item
                name="currentPassword"
                label="当前密码"
                rules={[{ required: true, message: "请输入当前密码" }]}
              >
                <Input.Password />
              </Form.Item>
              <Form.Item
                name="newPassword"
                label="新密码"
                rules={[{ required: true, min: 6, message: "至少 6 位" }]}
              >
                <Input.Password />
              </Form.Item>
              <Form.Item
                name="confirm"
                label="确认新密码"
                dependencies={["newPassword"]}
                rules={[
                  { required: true, message: "请再次输入新密码" },
                  ({ getFieldValue }) => ({
                    validator(_, v) {
                      if (!v || getFieldValue("newPassword") === v) {
                        return Promise.resolve();
                      }
                      return Promise.reject(new Error("两次输入不一致"));
                    }
                  })
                ]}
              >
                <Input.Password />
              </Form.Item>
              <Form.Item>
                <button onClick={changePassword} disabled={savingPw} style={{ padding: "4px 16px", cursor: "pointer" }}>
                  {savingPw ? "修改中..." : "修改密码"}
                </button>
              </Form.Item>
            </Form>
          </Card>
        </Col>
      </Row>
    </Space>
  );
}
```

- [ ] **Step 6: tsc + 浏览器手测**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"

cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done
echo "DEV_READY"
```

浏览器手测：
- admin 登录 → 访问 `/me` → 看到账户信息卡 + 两块表单
- 修改 displayName + email → 保存 → 顶部右上角 UserMenu 显示新名（如果 router.refresh 起效）
- 修改密码：错当前密码 → 报错；正确 → 提示「密码已修改，请重新登录」+ 跳 `/login`
- 用新密码登录 → 进 `/me` 看到账户信息卡更新

```bash
netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

- [ ] **Step 7: Commit**

```bash
git add platform/src/app/api/auth/me/route.ts \
        platform/src/app/api/auth/me/password/route.ts \
        platform/src/app/me/page.tsx \
        platform/src/app/me/MePage.tsx
git commit -m "feat(users): /me self-service page (PATCH /api/auth/me + POST /api/auth/me/password)"
```

---

### Task 5: 导航 + UserMenu + 13 步 curl E2E

**Files:**
- Modify: `platform/src/app/(dashboard)/DashboardShell.tsx` (add /users menu item)
- Modify: `platform/src/components/UserMenu.tsx` (add 「个人资料」 dropdown item)

**Interfaces:**
- Consumes: existing menu item pattern + Dropdown menu API
- Produces:
  - `/users` menu item visible to users with `admin:user`
  - `UserMenu` dropdown has 「个人资料」 item linking to `/me`

- [ ] **Step 1: 改 `DashboardShell.tsx` 新增 `/users` 菜单**

在 `MENU_ITEMS` 数组里，`{ key: "/reports", ... }` 之前追加：

```typescript
{ key: "/users", icon: <TeamOutlined />, label: <Link href="/users">用户管理</Link>, perm: "admin:user" },
```

并在 import 处把 `TeamOutlined` 加入：

```typescript
import {
  DatabaseOutlined,
  FilterOutlined,
  LineChartOutlined,
  FundProjectionScreenOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  CloudDownloadOutlined,
  TeamOutlined
} from "@ant-design/icons";
```

- [ ] **Step 2: 改 `UserMenu.tsx` 加「个人资料」菜单项**

替换文件内容为：

```tsx
"use client";
import { Dropdown, Avatar, Space, Typography } from "antd";
import { UserOutlined, IdcardOutlined, LogoutOutlined } from "@ant-design/icons";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { MenuProps } from "antd";

const { Text } = Typography;

interface Props {
  username: string;
  displayName: string | null;
}

export function UserMenu({ username, displayName }: Props) {
  const router = useRouter();

  async function onLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  const items: MenuProps["items"] = [
    {
      key: "profile",
      icon: <IdcardOutlined />,
      label: <Link href="/me">个人资料</Link>
    },
    { type: "divider" },
    { key: "logout", icon: <LogoutOutlined />, label: "退出登录", onClick: onLogout }
  ];

  return (
    <Dropdown menu={{ items }} placement="bottomRight">
      <Space style={{ cursor: "pointer" }}>
        <Avatar icon={<UserOutlined />} size="small" />
        <Text>{displayName || username}</Text>
      </Space>
    </Dropdown>
  );
}
```

- [ ] **Step 3: tsc**

```bash
cd /e/ToolDevelop/Stock/platform && npx tsc --noEmit && echo "TSC_OK"
```

预期 `EXIT=0`。

- [ ] **Step 4: 13 步 curl 矩阵**

```bash
cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done

# Step 0: 登录 admin
curl -s -c /tmp/c.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}' \
  -o /dev/null -w "STEP_0_LOGIN=%{http_code}\n"

# Step 1: GET /api/admin/users 包含 admin
curl -s -b /tmp/c.txt http://localhost:9001/api/admin/users | python -c "
import sys,json; d=json.loads(sys.stdin.read())
print('STEP_1_USERS:', [u['username'] for u in d['users']])"

# Step 2: POST /api/admin/users 创 alice
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/admin/users \
  -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"初始密码","displayName":"Alice","roles":["researcher"]}' \
  -o /dev/null -w "STEP_2_CREATE=%{http_code}\n"

# Step 3: 重复创 alice
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/admin/users \
  -H "Content-Type: application/json" -d '{"username":"alice","password":"x","roles":["viewer"]}' \
  -w "\nSTEP_3_DUP=%{http_code}\n"

# Step 4: POST /password 重置 alice
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/admin/users/2/password \
  -H "Content-Type: application/json" -d '{"password":"新密码456"}' \
  -o /dev/null -w "STEP_4_RESET=%{http_code}\n"

# Step 5: alice 登录（用新密码）
curl -s -c /tmp/c_alice.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"alice","password":"新密码456"}' \
  -o /dev/null -w "STEP_5_ALICE_LOGIN=%{http_code}\n"

# Step 6: PATCH 改 alice role
curl -s -b /tmp/c.txt -X PATCH http://localhost:9001/api/admin/users/2 \
  -H "Content-Type: application/json" -d '{"roles":["viewer"]}' \
  -o /dev/null -w "STEP_6_PATCH_ROLE=%{http_code}\n"

# Step 7: PATCH /api/auth/me 改 admin displayName
curl -s -b /tmp/c.txt -X PATCH http://localhost:9001/api/auth/me \
  -H "Content-Type: application/json" -d '{"displayName":"新管理员"}' \
  -o /dev/null -w "STEP_7_ME_PATCH=%{http_code}\n"

# Step 8: POST /api/auth/me/password 改密（admin 改自己）
curl -s -b /tmp/c.txt -X POST http://localhost:9001/api/auth/me/password \
  -H "Content-Type: application/json" -d '{"currentPassword":"admin","newPassword":"admin新密码"}' \
  -o /dev/null -w "STEP_8_ME_PW=%{http_code}\n"

# Step 9: 旧 cookie 应被踢
curl -s -b /tmp/c.txt -o /dev/null -w "STEP_9_OLD_SESSION=%{http_code}\n" http://localhost:9001/api/admin/users

# Step 10: DELETE alice
curl -s -b /tmp/c.txt -X DELETE http://localhost:9001/api/admin/users/2 \
  -o /dev/null -w "STEP_10_DELETE=%{http_code}\n"

# Step 11: DELETE admin 自己（应 400）
curl -s -b /tmp/c.txt -X DELETE http://localhost:9001/api/admin/users/1 \
  -w "\nSTEP_11_SELF_DEL=%{http_code}\n"

# Step 12: 跳过 — 唯一 admin 已被 self-del 检查阻止

# Step 13: 非 admin 调用 /api/admin/users
# （alice 已被删，用 viewer 角色 user 测试：先创建一个 viewer）
curl -s -c /tmp/c_admin.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"admin","password":"admin新密码"}' \
  -o /dev/null

curl -s -b /tmp/c_admin.txt -X POST http://localhost:9001/api/admin/users \
  -H "Content-Type: application/json" \
  -d '{"username":"viewer1","password":"初始密码","roles":["viewer"]}' \
  -o /dev/null

curl -s -c /tmp/c_v.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" -d '{"username":"viewer1","password":"初始密码"}' \
  -o /dev/null

curl -s -b /tmp/c_v.txt -o /dev/null -w "STEP_13_NON_ADMIN=%{http_code}\n" http://localhost:9001/api/admin/users

# 清理：删除 viewer1
curl -s -b /tmp/c_admin.txt -X DELETE http://localhost:9001/api/admin/users/3 \
  -o /dev/null

netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

预期：
- STEP_0_LOGIN=200, STEP_1_USERS 含 ["admin"]
- STEP_2_CREATE=200, STEP_3_DUP=400 (username already exists)
- STEP_4_RESET=200, STEP_5_ALICE_LOGIN=200
- STEP_6_PATCH_ROLE=200, STEP_7_ME_PATCH=200
- STEP_8_ME_PW=200, STEP_9_OLD_SESSION=500 (session 已被 cascade 删)
- STEP_10_DELETE=200, STEP_11_SELF_DEL=400 (cannot delete self)
- STEP_13_NON_ADMIN=500 (Phase 8 现状接受)

- [ ] **Step 5: 浏览器手测（人工）**

启动 dev：
```bash
cd /e/ToolDevelop/Stock/platform && npm run dev > /tmp/dev.log 2>&1 &
echo $! > /tmp/dev.pid
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  sleep 2
  curl -s -o /dev/null -w "%{http_code}" http://localhost:9001/ | grep -q 200 && break
done
echo "DEV_READY"
```

检查项：
1. admin 登录 → 左侧菜单出现「用户管理」项 → 点击进 `/users`
2. `/users` 看到 admin 行 + 「+ 新建用户」按钮
3. 创建 alice → 表格出现新行
4. alice 登录 → 顶部头像点开 dropdown → 出现「个人资料」项 → 点击进 `/me`
5. alice 改 displayName + 改密（用当前密码验证）→ 旧密码失效
6. admin 把 alice isActive=false → alice 再次登录被拒
7. admin 删除 alice → 行消失

清理：
```bash
netstat -ano | grep ":9001" | grep LISTENING | awk '{print $5}' | head -1 | xargs -I{} taskkill //F //PID {}
rm /tmp/dev.pid
```

- [ ] **Step 6: 最终 commit**

```bash
git add platform/src/app/\(dashboard\)/DashboardShell.tsx \
        platform/src/components/UserMenu.tsx
git commit -m "feat(users): /users menu entry + UserMenu 个人资料 link"
```

---

## Self-Review

**1. Spec 覆盖检查：**

| Spec 章节 | 对应 Task |
|---|---|
| §2.1 G1 列出用户 | T1 (GET /api/admin/users) |
| §2.1 G2 创建用户 | T2 (POST + Modal) |
| §2.1 G3 编辑用户 | T2 (PATCH + Modal) |
| §2.1 G4 重置密码 | T3 (POST /password) |
| §2.1 G5 硬删除 | T3 (DELETE) |
| §2.1 G6 启/禁 | T3 (Switch) |
| §2.1 G7 自服务查看 | T4 (GET /api/auth/me 已存在 + MePage) |
| §2.1 G8 自服务改 displayName/email | T4 (PATCH /api/auth/me + MePage) |
| §2.1 G9 自服务改密 | T4 (POST /api/auth/me/password + MePage) |
| §6.1-6.9 API 端点 | T1 (6.1, 6.9), T2 (6.2, 6.3), T3 (6.4, 6.5), T4 (6.6-6.8) |
| §4 组件 | T1 (UsersPage 只读), T2 (Modal), T3 (行操作), T4 (MePage) |
| §7 错误处理 | 全部任务（业务 400 + auth 401/500） |
| §8 测试 | T1-T4 各任务 curl/tsc；T5 E2E 13 步 + 浏览器 |
| §9 文件清单 | 10 新建 + 3 修改（DashboardShell, UserMenu, seed.ts 仅注释） |
| §10 风险 | T5 (E2E 涵盖)；后续 phase 10c 错误中间件不在本计划 |

**2. 占位符扫描：** 无 TBD / TODO / "implement later" / "add validation"。

**3. 类型一致性：**
- `UserRow` 在 T1/T2/T3 都一致（id, username, displayName, email, isActive, createdAt, roles）
- `UserFormValues` 在 T2 声明并在 T2/T3 import
- `AuthUser`（来自 `@/types/auth`）在 T4 的 MePage props 使用
- API URL 全部稳定：`/api/admin/users`, `/api/admin/users/[id]`, `/api/admin/users/[id]/password`, `/api/admin/roles`, `/api/auth/me`, `/api/auth/me/password`
- Page URL：`/users`, `/me`
- 角色 code：`admin` / `researcher` / `viewer`（seed 已固定）

**4. Spec 实际差异 vs 草案：** 实施中将 `/api/me/*` 改为 `/api/auth/me/*`（与 Phase 1 已存在的 `/api/auth/me` GET 命名空间一致）。Spec 已 commit (`bc5c5a4`) 反映此变更。

---

## 完成后的 followups（不进本计划）

- Phase 10c 统一错误中间件：把 admin 路由 throw → 500 收敛为结构化 401/403
- Phase 10b 报告导出（独立 phase）
- Role / Permission CRUD UI（用 `admin:role` 权限码）
- 审计日志
- 邮件重置密码