# A 股数据平台实施计划 - 阶段 1（工程脚手架 + 认证）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 初始化 Next.js 15 + MySQL 8 + Prisma + Ant Design 5 工程脚手架，实现用户登录、会话、RBAC 权限中间件，并在 9001 端口启动。

**Architecture:** Next.js 15 App Router 全栈一体，Prisma 连接 MySQL 8，NextAuth.js 处理认证，自实现 RBAC 权限检查，Ant Design 5 提供登录 UI 和 Dashboard 框架。DuckDB 用于后续阶段查询 Parquet 数据。

**Tech Stack:** Next.js 15, TypeScript 5, Ant Design 5, Prisma 5, MySQL 8, NextAuth.js 4, bcryptjs, zod

## Global Constraints

- Node.js >= 20.0.0
- MySQL 8 本地服务（端口 3306）
- Next.js 运行端口：9001
- 项目路径：E:\\ToolDevelop\\Stock\\platform
- 数据目录（只读）：E:\\ToolDevelop\\Stock\\data
- TypeScript strict mode 开启
- 所有 API 必须经过认证中间件（除 /api/auth/login）
- 密码使用 bcryptjs 哈希（cost=10）
- Session 存储在 MySQL（不依赖 JWT）
- 默认管理员：用户名 `admin`，密码 `admin`
- 默认角色：admin / researcher / viewer
- 不使用 Tailwind CSS

---

## File Structure

### 新建文件

```
platform/
├─ prisma/
│  ├─ schema.prisma
│  └─ seed.ts
├─ src/
│  ├─ app/
│  │  ├─ layout.tsx
│  │  ├─ page.tsx                       首页（重定向到 /dashboard）
│  │  ├─ providers.tsx                  AntdRegistry + ConfigProvider
│  │  ├─ (auth)/
│  │  │  └─ login/
│  │  │     └─ page.tsx                登录页
│  │  ├─ (dashboard)/
│  │  │  ├─ layout.tsx                  Dashboard 布局（含菜单、用户信息）
│  │  │  └─ dashboard/
│  │  │     └─ page.tsx                Dashboard 首页
│  │  └─ api/
│  │     ├─ auth/
│  │     │  ├─ login/route.ts
│  │     │  ├─ logout/route.ts
│  │     │  └─ me/route.ts
│  ├─ lib/
│  │  ├─ prisma.ts                      PrismaClient 单例
│  │  ├─ auth.ts                        会话工具
│  │  ├─ rbac.ts                        权限检查
│  │  ├─ password.ts                    bcrypt 封装
│  │  └─ session.ts                     cookie 工具
│  ├─ components/
│  │  └─ UserMenu.tsx                   右上角用户菜单
│  ├─ types/
│  │  └─ auth.ts                        User / Role / Permission 类型
│  └─ middleware.ts                     路由保护
├─ .env
├─ .env.example
├─ next.config.mjs
├─ package.json
└─ tsconfig.json
```

---

### Task 1: 初始化 Next.js 工程

**Files:**
- Create: `platform/package.json`
- Create: `platform/tsconfig.json`
- Create: `platform/next.config.mjs`
- Create: `platform/.gitignore`

**Interfaces:**
- Produces: 一个可以 `pnpm dev` 启动的最小 Next.js 15 项目

- [ ] **Step 1: 创建 platform/package.json**

```json
{
  "name": "stock-platform",
  "version": "0.1.0",
  "private": true,
  "scripts": {
    "dev": "next dev -p 9001",
    "build": "next build",
    "start": "next start -p 9001",
    "lint": "next lint",
    "prisma:generate": "prisma generate",
    "prisma:migrate": "prisma migrate dev",
    "prisma:seed": "tsx prisma/seed.ts",
    "tsc": "tsc --noEmit"
  },
  "dependencies": {
    "next": "15.0.3",
    "react": "19.0.0-rc-66855b96-20241106",
    "react-dom": "19.0.0-rc-66855b96-20241106",
    "antd": "^5.21.0",
    "@ant-design/icons": "^5.5.0",
    "@ant-design/nextjs-registry": "^1.0.0",
    "@prisma/client": "^5.22.0",
    "bcryptjs": "^2.4.3",
    "zod": "^3.23.8",
    "dayjs": "^1.11.13"
  },
  "devDependencies": {
    "prisma": "^5.22.0",
    "typescript": "^5.6.3",
    "@types/node": "^22.9.0",
    "@types/react": "^18.3.12",
    "@types/react-dom": "^18.3.1",
    "@types/bcryptjs": "^2.4.6",
    "tsx": "^4.19.2"
  }
}
```

- [ ] **Step 2: 创建 platform/tsconfig.json**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["dom", "dom.iterable", "esnext"],
    "allowJs": false,
    "skipLibCheck": true,
    "strict": true,
    "noEmit": true,
    "esModuleInterop": true,
    "module": "esnext",
    "moduleResolution": "bundler",
    "resolveJsonModule": true,
    "isolatedModules": true,
    "jsx": "preserve",
    "incremental": true,
    "plugins": [{ "name": "next" }],
    "baseUrl": ".",
    "paths": {
      "@/*": ["./src/*"]
    }
  },
  "include": ["next-env.d.ts", "**/*.ts", "**/*.tsx", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
```

- [ ] **Step 3: 创建 platform/next.config.mjs**

```javascript
/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["antd", "@ant-design/icons", "rc-util", "rc-pagination", "rc-picker"],
  experimental: {
    optimizePackageImports: ["antd", "@ant-design/icons"]
  }
};
export default nextConfig;
```

- [ ] **Step 4: 创建 platform/.gitignore**

```
node_modules
.next
.env
.env.local
*.log
.DS_Store
prisma/migrations/dev.db*
```

- [ ] **Step 5: 安装依赖**

Run: `cd platform && pnpm install`
Expected: 安装成功，无错误

- [ ] **Step 6: 验证 Next.js 可以启动**

创建临时 `platform/src/app/page.tsx`：

```tsx
export default function Home() {
  return <div>Stock Platform</div>;
}
```

创建 `platform/src/app/layout.tsx`：

```tsx
import type { ReactNode } from "react";

export const metadata = {
  title: "Stock Platform",
  description: "A 股数据平台"
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
```

Run: `cd platform && pnpm dev`
Expected: 启动日志包含 `Local: http://localhost:9001`，访问 `http://localhost:9001` 看到 "Stock Platform"

- [ ] **Step 7: 提交**

```bash
cd platform
git init
git add .
git commit -m "feat: init next.js 15 project"
```

---

### Task 2: 配置 Prisma 与 MySQL 连接

**Files:**
- Create: `platform/prisma/schema.prisma`
- Create: `platform/.env`
- Create: `platform/.env.example`
- Create: `platform/src/lib/prisma.ts`

**Interfaces:**
- Consumes: MySQL 8 在 localhost:3306 可用，root 密码已知
- Produces: `getPrisma()` 单例；`prisma` 命名导出

- [ ] **Step 1: 创建 platform/.env.example**

```
DATABASE_URL="mysql://root:password@localhost:3306/stock_platform"
SESSION_SECRET="change-me-to-random-32-chars"
```

- [ ] **Step 2: 创建 platform/.env**

从 `.env.example` 复制，填入真实 MySQL 密码。

- [ ] **Step 3: 创建 platform/prisma/schema.prisma**

```prisma
generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "mysql"
  url      = env("DATABASE_URL")
}

model User {
  id           Int        @id @default(autoincrement())
  username     String     @unique
  passwordHash String
  displayName  String?
  email        String?
  isActive     Boolean    @default(true)
  createdAt    DateTime   @default(now())
  updatedAt    DateTime   @updatedAt
  roles        UserRole[]
  sessions     Session[]
}

model Role {
  id          Int              @id @default(autoincrement())
  code        String           @unique
  name        String
  users       UserRole[]
  permissions RolePermission[]
}

model Permission {
  id    Int              @id @default(autoincrement())
  code  String           @unique
  name  String
  roles RolePermission[]
}

model UserRole {
  userId Int
  roleId Int
  user   User @relation(fields: [userId], references: [id], onDelete: Cascade)
  role   Role @relation(fields: [roleId], references: [id], onDelete: Cascade)

  @@id([userId, roleId])
}

model RolePermission {
  roleId       Int
  permissionId Int
  role         Role       @relation(fields: [roleId], references: [id], onDelete: Cascade)
  permission   Permission @relation(fields: [permissionId], references: [id], onDelete: Cascade)

  @@id([roleId, permissionId])
}

model Session {
  id        Int      @id @default(autoincrement())
  userId    Int
  token     String   @unique
  expiresAt DateTime
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id], onDelete: Cascade)

  @@index([token])
  @@index([expiresAt])
}
```

- [ ] **Step 4: 创建 platform/src/lib/prisma.ts**

```typescript
import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["query", "error", "warn"] : ["error"]
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
```

- [ ] **Step 5: 创建 MySQL 数据库**

Run: `mysql -u root -p -e "CREATE DATABASE stock_platform CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"`
Expected: 数据库创建成功

- [ ] **Step 6: 运行迁移**

Run: `cd platform && pnpm prisma migrate dev --name init`
Expected: 生成 `prisma/migrations/<timestamp>_init/` 和 `prisma/migrations/migration_lock.toml`，Prisma Client 生成成功

- [ ] **Step 7: 验证 Prisma 连接**

创建临时 `platform/scripts/test-prisma.ts`：

```typescript
import { prisma } from "../src/lib/prisma";

async function main() {
  const count = await prisma.user.count();
  console.log("user count:", count);
}

main()
  .then(() => process.exit(0))
  .catch(e => {
    console.error(e);
    process.exit(1);
  });
```

Run: `cd platform && pnpm tsx scripts/test-prisma.ts`
Expected: 输出 `user count: 0`

删除 `platform/scripts/test-prisma.ts`。

- [ ] **Step 8: 提交**

```bash
git add .
git commit -m "feat: configure prisma with mysql"
```

---

### Task 3: 编写 Prisma 种子脚本（角色 + 权限 + 管理员）

**Files:**
- Create: `platform/prisma/seed.ts`

**Interfaces:**
- Consumes: Prisma Client, bcryptjs
- Produces: 三个角色、9 个权限、admin 用户（用户名 `admin`，密码 `admin`）

- [ ] **Step 1: 创建 platform/prisma/seed.ts**

```typescript
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

const prisma = new PrismaClient();

const PERMISSIONS = [
  { code: "data:read", name: "查看数据" },
  { code: "screener:run", name: "运行选股" },
  { code: "backtest:run", name: "运行回测" },
  { code: "factor:run", name: "运行因子分析" },
  { code: "realtime:read", name: "查看实时行情" },
  { code: "report:export", name: "导出报告" },
  { code: "job:run", name: "触发采集任务" },
  { code: "admin:user", name: "管理用户" },
  { code: "admin:role", name: "管理角色" }
];

const ROLE_PERMS: Record<string, string[]> = {
  admin: PERMISSIONS.map(p => p.code),
  researcher: ["data:read", "screener:run", "backtest:run", "factor:run", "report:export"],
  viewer: ["data:read", "realtime:read"]
};

async function main() {
  for (const p of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { code: p.code },
      update: { name: p.name },
      create: p
    });
  }

  for (const [code, name] of Object.entries({
    admin: "管理员",
    researcher: "研究员",
    viewer: "访客"
  })) {
    const role = await prisma.role.upsert({
      where: { code },
      update: { name },
      create: { code, name }
    });

    const permCodes = ROLE_PERMS[code];
    const perms = await prisma.permission.findMany({
      where: { code: { in: permCodes } }
    });
    await prisma.rolePermission.deleteMany({ where: { roleId: role.id } });
    await prisma.rolePermission.createMany({
      data: perms.map(p => ({ roleId: role.id, permissionId: p.id }))
    });
  }

  const passwordHash = await bcrypt.hash("admin", 10);
  const adminRole = await prisma.role.findUnique({ where: { code: "admin" } });
  if (!adminRole) throw new Error("admin role not found");

  const admin = await prisma.user.upsert({
    where: { username: "admin" },
    update: { passwordHash, isActive: true },
    create: {
      username: "admin",
      passwordHash,
      displayName: "系统管理员",
      isActive: true
    }
  });

  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: adminRole.id } },
    update: {},
    create: { userId: admin.id, roleId: adminRole.id }
  });

  console.log("seed done");
}

main()
  .then(() => prisma.$disconnect())
  .catch(async e => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
```

- [ ] **Step 2: 在 package.json 添加 prisma seed 配置**

修改 `platform/package.json`，添加 `prisma` 字段：

```json
  "prisma": {
    "seed": "tsx prisma/seed.ts"
  }
```

- [ ] **Step 3: 运行种子**

Run: `cd platform && pnpm prisma db seed`
Expected: 输出 `seed done`

- [ ] **Step 4: 验证种子数据**

创建 `platform/scripts/verify-seed.ts`：

```typescript
import { prisma } from "../src/lib/prisma";

async function main() {
  const users = await prisma.user.findMany({
    include: { roles: { include: { role: { include: { permissions: { include: { permission: true } } } } } } }
  });
  for (const u of users) {
    console.log(`user: ${u.username}`);
    for (const ur of u.roles) {
      console.log(`  role: ${ur.role.code}`);
      for (const rp of ur.role.permissions) {
        console.log(`    perm: ${rp.permission.code}`);
      }
    }
  }
}

main().then(() => process.exit(0)).catch(e => { console.error(e); process.exit(1); });
```

Run: `cd platform && pnpm tsx scripts/verify-seed.ts`
Expected: 输出 admin 用户和所有权限

删除 `platform/scripts/verify-seed.ts`。

- [ ] **Step 5: 提交**

```bash
git add .
git commit -m "feat: seed roles, permissions and admin user"
```

---

### Task 4: 实现密码工具与会话工具

**Files:**
- Create: `platform/src/lib/password.ts`
- Create: `platform/src/lib/session.ts`
- Create: `platform/src/types/auth.ts`

**Interfaces:**
- Produces:
  - `hashPassword(plain): Promise<string>`
  - `verifyPassword(plain, hash): Promise<boolean>`
  - `createSessionToken(): string`（32 字节随机 hex）
  - `setSessionCookie(token, expiresAt): void`
  - `clearSessionCookie(): void`
  - `getSessionToken(): string | undefined`

- [ ] **Step 1: 创建 platform/src/types/auth.ts**

```typescript
export interface AuthUser {
  id: number;
  username: string;
  displayName: string | null;
  permissions: string[];
  roles: string[];
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface LoginResponse {
  user: AuthUser;
}
```

- [ ] **Step 2: 创建 platform/src/lib/password.ts**

```typescript
import bcrypt from "bcryptjs";

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}
```

- [ ] **Step 3: 创建 platform/src/lib/session.ts**

```typescript
import { cookies } from "next/headers";
import crypto from "crypto";

const COOKIE_NAME = "sp_session";
const SESSION_DAYS = 7;

export function createSessionToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function getSessionExpiry(): Date {
  return new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const store = await cookies();
  store.set(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
    secure: process.env.NODE_ENV === "production"
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  store.set(COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    expires: new Date(0)
  });
}

export async function getSessionToken(): Promise<string | undefined> {
  const store = await cookies();
  return store.get(COOKIE_NAME)?.value;
}
```

- [ ] **Step 4: 验证 TypeScript 编译**

Run: `cd platform && pnpm tsc`
Expected: 无错误

- [ ] **Step 5: 提交**

```bash
git add .
git commit -m "feat: add password and session utilities"
```

---

### Task 5: 实现认证服务（login / logout / me）

**Files:**
- Create: `platform/src/lib/auth.ts`
- Create: `platform/src/app/api/auth/login/route.ts`
- Create: `platform/src/app/api/auth/logout/route.ts`
- Create: `platform/src/app/api/auth/me/route.ts`

**Interfaces:**
- Produces:
  - `getCurrentUser(): Promise<AuthUser | null>`
  - `login(username, password): Promise<AuthUser>`
  - `logout(): Promise<void>`
  - `requirePermission(code: string): Promise<AuthUser>`

- [ ] **Step 1: 创建 platform/src/lib/auth.ts**

```typescript
import { prisma } from "./prisma";
import { hashPassword, verifyPassword } from "./password";
import { createSessionToken, getSessionExpiry, setSessionCookie, clearSessionCookie, getSessionToken } from "./session";
import type { AuthUser } from "@/types/auth";

export async function getUserPermissions(userId: number): Promise<{ permissions: string[]; roles: string[] }> {
  const userRoles = await prisma.userRole.findMany({
    where: { userId },
    include: {
      role: {
        include: {
          permissions: { include: { permission: true } }
        }
      }
    }
  });

  const permissions = new Set<string>();
  const roles = new Set<string>();
  for (const ur of userRoles) {
    roles.add(ur.role.code);
    for (const rp of ur.role.permissions) {
      permissions.add(rp.permission.code);
    }
  }

  return {
    permissions: Array.from(permissions),
    roles: Array.from(roles)
  };
}

export async function getCurrentUser(): Promise<AuthUser | null> {
  const token = await getSessionToken();
  if (!token) return null;

  const session = await prisma.session.findUnique({
    where: { token },
    include: { user: true }
  });
  if (!session || session.expiresAt < new Date()) return null;

  const { permissions, roles } = await getUserPermissions(session.userId);
  return {
    id: session.user.id,
    username: session.user.username,
    displayName: session.user.displayName,
    permissions,
    roles
  };
}

export async function login(username: string, password: string): Promise<AuthUser> {
  const user = await prisma.user.findUnique({
    where: { username }
  });
  if (!user || !user.isActive) {
    throw new Error("invalid credentials");
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    throw new Error("invalid credentials");
  }

  const token = createSessionToken();
  const expiresAt = getSessionExpiry();
  await prisma.session.create({
    data: { userId: user.id, token, expiresAt }
  });
  await setSessionCookie(token, expiresAt);

  const { permissions, roles } = await getUserPermissions(user.id);
  return {
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    permissions,
    roles
  };
}

export async function logout(): Promise<void> {
  const token = await getSessionToken();
  if (token) {
    await prisma.session.deleteMany({ where: { token } });
  }
  await clearSessionCookie();
}

export async function requirePermission(code: string): Promise<AuthUser> {
  const user = await getCurrentUser();
  if (!user) {
    throw new Error("unauthorized");
  }
  if (!user.permissions.includes(code)) {
    throw new Error("forbidden");
  }
  return user;
}

export { hashPassword };
```

- [ ] **Step 2: 创建 platform/src/app/api/auth/login/route.ts**

```typescript
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { login } from "@/lib/auth";

const schema = z.object({
  username: z.string().min(1),
  password: z.string().min(1)
});

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  try {
    const user = await login(parsed.data.username, parsed.data.password);
    return NextResponse.json({ user });
  } catch (e) {
    return NextResponse.json({ error: "invalid credentials" }, { status: 401 });
  }
}
```

- [ ] **Step 3: 创建 platform/src/app/api/auth/logout/route.ts**

```typescript
import { NextResponse } from "next/server";
import { logout } from "@/lib/auth";

export async function POST() {
  await logout();
  return NextResponse.json({ ok: true });
}
```

- [ ] **Step 4: 创建 platform/src/app/api/auth/me/route.ts**

```typescript
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";

export async function GET() {
  const user = await getCurrentUser();
  return NextResponse.json({ user });
}
```

- [ ] **Step 5: 验证 TypeScript 编译**

Run: `cd platform && pnpm tsc`
Expected: 无错误

- [ ] **Step 6: 手动测试 login**

启动 dev server：

```bash
cd platform && pnpm dev
```

另开终端测试：

```bash
curl -i -X POST http://localhost:9001/api/auth/login -H "Content-Type: application/json" -d '{"username":"admin","password":"admin"}'
```

Expected: HTTP 200，返回 `{ "user": { ... } }`

```bash
curl -i http://localhost:9001/api/auth/me
```

Expected: HTTP 200，返回当前用户

```bash
curl -i -X POST http://localhost:9001/api/auth/login -H "Content-Type: application/json" -d '{"username":"admin","password":"wrong"}'
```

Expected: HTTP 401

- [ ] **Step 7: 提交**

```bash
git add .
git commit -m "feat: implement login, logout, me APIs"
```

---

### Task 6: 实现登录页面

**Files:**
- Create: `platform/src/app/providers.tsx`
- Create: `platform/src/app/layout.tsx`（覆盖原文件）
- Create: `platform/src/app/(auth)/login/page.tsx`

**Interfaces:**
- Produces: 用户可以访问 `/login`，输入 `admin/admin` 登录成功，跳转到 `/dashboard`

- [ ] **Step 1: 创建 platform/src/app/providers.tsx**

```tsx
"use client";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import { ConfigProvider, App as AntApp } from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ReactNode } from "react";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AntdRegistry>
      <ConfigProvider locale={zhCN} theme={{ token: { colorPrimary: "#1677ff" } }}>
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </AntdRegistry>
  );
}
```

- [ ] **Step 2: 修改 platform/src/app/layout.tsx**

```tsx
import type { ReactNode } from "react";
import { Providers } from "./providers";

export const metadata = {
  title: "Stock Platform",
  description: "A 股数据平台"
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body style={{ margin: 0 }}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
```

- [ ] **Step 3: 创建 platform/src/app/(auth)/login/page.tsx**

```tsx
"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Form, Input, Button, Card, Typography, Alert, Space } from "antd";
import { UserOutlined, LockOutlined } from "@ant-design/icons";

const { Title, Text } = Typography;

export default function LoginPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onFinish(values: { username: string; password: string }) {
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values)
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error || "登录失败");
        return;
      }
      router.push("/dashboard");
      router.refresh();
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#f0f2f5"
      }}
    >
      <Card style={{ width: 380 }}>
        <Space direction="vertical" size="large" style={{ width: "100%" }}>
          <div style={{ textAlign: "center" }}>
            <Title level={3} style={{ marginBottom: 4 }}>
              A 股数据平台
            </Title>
            <Text type="secondary">个人研究与回测</Text>
          </div>
          {error && <Alert type="error" message={error} showIcon />}
          <Form layout="vertical" onFinish={onFinish} autoComplete="off">
            <Form.Item
              label="用户名"
              name="username"
              rules={[{ required: true, message: "请输入用户名" }]}
            >
              <Input prefix={<UserOutlined />} placeholder="admin" size="large" />
            </Form.Item>
            <Form.Item
              label="密码"
              name="password"
              rules={[{ required: true, message: "请输入密码" }]}
            >
              <Input.Password prefix={<LockOutlined />} placeholder="admin" size="large" />
            </Form.Item>
            <Form.Item>
              <Button type="primary" htmlType="submit" loading={loading} size="large" block>
                登录
              </Button>
            </Form.Item>
          </Form>
          <Text type="secondary" style={{ textAlign: "center", display: "block" }}>
            默认账号：admin / admin
          </Text>
        </Space>
      </Card>
    </div>
  );
}
```

- [ ] **Step 4: 验证登录页**

确保 dev server 还在运行。访问 `http://localhost:9001/login`。

Expected: 看到登录卡片，输入 admin/admin 后跳转。

- [ ] **Step 5: 提交**

```bash
git add .
git commit -m "feat: implement login page"
```

---

### Task 7: 实现 Dashboard 框架（菜单 + 用户菜单）

**Files:**
- Create: `platform/src/app/(dashboard)/layout.tsx`
- Create: `platform/src/app/(dashboard)/dashboard/page.tsx`
- Create: `platform/src/components/UserMenu.tsx`
- Modify: `platform/src/app/page.tsx`

**Interfaces:**
- Produces: 用户登录后看到 Dashboard，左侧菜单（数据浏览、选股器、回测、因子分析、实时行情、报告），右上角用户菜单（显示名 + 退出）。

- [ ] **Step 1: 创建 platform/src/app/page.tsx**

```tsx
import { redirect } from "next/navigation";

export default function Home() {
  redirect("/dashboard");
}
```

- [ ] **Step 2: 创建 platform/src/components/UserMenu.tsx**

```tsx
"use client";
import { Dropdown, Avatar, Space, Typography } from "antd";
import { UserOutlined, LogoutOutlined } from "@ant-design/icons";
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

- [ ] **Step 3: 创建 platform/src/app/(dashboard)/layout.tsx**

```tsx
import { redirect } from "next/navigation";
import { Layout, Menu } from "antd";
import {
  DatabaseOutlined,
  FilterOutlined,
  LineChartOutlined,
  FundProjectionScreenOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  CloudDownloadOutlined
} from "@ant-design/icons";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { UserMenu } from "@/components/UserMenu";

const { Header, Sider, Content } = Layout;

const MENU_ITEMS = [
  { key: "/dashboard", icon: <LineChartOutlined />, label: <Link href="/dashboard">概览</Link> },
  { key: "/data", icon: <DatabaseOutlined />, label: <Link href="/data">数据浏览</Link>, perm: "data:read" },
  { key: "/screener", icon: <FilterOutlined />, label: <Link href="/screener">选股器</Link>, perm: "screener:run" },
  { key: "/backtest", icon: <FundProjectionScreenOutlined />, label: <Link href="/backtest">回测</Link>, perm: "backtest:run" },
  { key: "/factors", icon: <LineChartOutlined />, label: <Link href="/factors">因子分析</Link>, perm: "factor:run" },
  { key: "/realtime", icon: <ThunderboltOutlined />, label: <Link href="/realtime">实时行情</Link>, perm: "realtime:read" },
  { key: "/jobs", icon: <CloudDownloadOutlined />, label: <Link href="/jobs">采集管理</Link>, perm: "job:run" },
  { key: "/reports", icon: <FileTextOutlined />, label: <Link href="/reports">报告中心</Link>, perm: "report:export" }
];

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const items = MENU_ITEMS.filter(m => !m.perm || user.permissions.includes(m.perm)).map(({ key, icon, label }) => ({
    key,
    icon,
    label
  }));

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Sider theme="dark" breakpoint="lg" collapsedWidth={0}>
        <div
          style={{
            color: "#fff",
            padding: 16,
            textAlign: "center",
            fontWeight: "bold",
            fontSize: 16,
            borderBottom: "1px solid #1f1f1f"
          }}
        >
          A 股数据平台
        </div>
        <Menu theme="dark" mode="inline" items={items} defaultSelectedKeys={["/dashboard"]} />
      </Sider>
      <Layout>
        <Header
          style={{
            background: "#fff",
            padding: "0 24px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "1px solid #f0f0f0"
          }}
        >
          <div />
          <UserMenu username={user.username} displayName={user.displayName} />
        </Header>
        <Content style={{ padding: 24, background: "#f0f2f5" }}>{children}</Content>
      </Layout>
    </Layout>
  );
}
```

- [ ] **Step 4: 创建 platform/src/app/(dashboard)/dashboard/page.tsx**

```tsx
import { Card, Row, Col, Statistic, Typography } from "antd";
import { DatabaseOutlined, StockOutlined } from "@ant-design/icons";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const { Title } = Typography;

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) return null;

  const [userCount, roleCount, permCount, sessionCount] = await Promise.all([
    prisma.user.count(),
    prisma.role.count(),
    prisma.permission.count(),
    prisma.session.count()
  ]);

  return (
    <div>
      <Title level={3}>欢迎回来，{user.displayName || user.username}</Title>
      <Row gutter={16} style={{ marginTop: 16 }}>
        <Col span={6}>
          <Card>
            <Statistic title="用户数" value={userCount} prefix={<StockOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="角色数" value={roleCount} prefix={<StockOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="权限数" value={permCount} prefix={<DatabaseOutlined />} />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic title="活跃会话" value={sessionCount} prefix={<DatabaseOutlined />} />
          </Card>
        </Col>
      </Row>
      <Card title="角色权限" style={{ marginTop: 16 }}>
        <p>您的角色：{user.roles.join(", ")}</p>
        <p>您的权限：{user.permissions.join(", ")}</p>
      </Card>
    </div>
  );
}
```

- [ ] **Step 5: 验证 dashboard**

访问 `http://localhost:9001/`，未登录会跳转到 `/login`。登录后跳转到 `/dashboard`，看到 4 个统计卡片和角色权限信息。

- [ ] **Step 6: 提交**

```bash
git add .
git commit -m "feat: dashboard layout with menu and user info"
```

---

### Task 8: 实现路由保护中间件

**Files:**
- Create: `platform/src/middleware.ts`

**Interfaces:**
- Produces: 未登录访问 `/dashboard` 等受保护页面时自动跳转到 `/login`

- [ ] **Step 1: 创建 platform/src/middleware.ts**

```typescript
import { NextResponse, type NextRequest } from "next/server";

const PUBLIC_PATHS = ["/login", "/api/auth/login"];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const hasSession = req.cookies.get("sp_session")?.value;

  if (PUBLIC_PATHS.includes(pathname) || pathname.startsWith("/_next") || pathname.startsWith("/favicon")) {
    return NextResponse.next();
  }

  if (!hasSession) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    const url = req.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"]
};
```

- [ ] **Step 2: 验证未登录拦截**

退出登录后访问 `http://localhost:9001/dashboard`。

Expected: 跳转到 `/login`。

直接访问 `http://localhost:9001/api/auth/me`（带 cookie）。

Expected: HTTP 401（不携带 session cookie 时）。

- [ ] **Step 3: 提交**

```bash
git add .
git commit -m "feat: add route protection middleware"
```

---

### Task 9: 端到端验证

**Files:** 无新增

- [ ] **Step 1: 验证流程**

```bash
# 1. 重新启动 dev server
cd platform && pnpm dev

# 2. 测试登录
curl -i -c cookies.txt -X POST http://localhost:9001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin"}'
```

Expected: HTTP 200，cookie 保存到 cookies.txt。

```bash
# 3. 测试 me 接口
curl -i -b cookies.txt http://localhost:9001/api/auth/me
```

Expected: HTTP 200，返回 user。

```bash
# 4. 测试未登录访问
curl -i http://localhost:9001/api/auth/me
```

Expected: HTTP 401。

- [ ] **Step 2: 浏览器验证**

1. 访问 `http://localhost:9001/`
2. 自动跳转到 `/login`
3. 输入 admin/admin
4. 跳转到 `/dashboard`，看到 4 个统计卡片
5. 点击右上角用户名 → 退出
6. 自动跳转到 `/login`
7. 重新登录回到 dashboard

- [ ] **Step 3: 验证 TypeScript**

Run: `cd platform && pnpm tsc`
Expected: 无错误

- [ ] **Step 4: 提交（如有修改）**

```bash
git add .
git commit -m "chore: phase 1 e2e verification"
```

---

## Self-Review Checklist

- [x] 工程脚手架（Task 1）— Next.js 15、TypeScript、依赖、启动验证
- [x] Prisma + MySQL（Task 2）— schema、单例、迁移
- [x] 种子数据（Task 3）— 角色、权限、admin 用户
- [x] 密码与 session（Task 4）— bcrypt、cookie 工具
- [x] 认证 API（Task 5）— login/logout/me、requirePermission
- [x] 登录页（Task 6）— Ant Design 表单
- [x] Dashboard 框架（Task 7）— 菜单、用户菜单、统计
- [x] 路由保护（Task 8）— middleware
- [x] E2E 验证（Task 9）— curl + 浏览器

类型一致性：

- `AuthUser` 在 `types/auth.ts` 定义，`auth.ts` 和所有调用方一致
- `hashPassword` 在 `password.ts` 定义，`auth.ts` 重导出保持 API 稳定
- `getCurrentUser` 返回 `AuthUser | null`，dashboard 处理 null 情况
- cookie 名 `sp_session` 在 `session.ts` 和 `middleware.ts` 一致

无占位符。所有步骤都有具体代码、命令、期望输出。
