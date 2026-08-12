# Phase 10a — 用户管理 设计文档

> **状态**：草案 v1
> **日期**：2026-08-12
> **目标 phase**：Phase 10a（Phase 10 已拆分为 10a 用户管理 / 10b 报告导出 / 10c 错误中间件，按用户优先级排序）

## 1. 背景与动机

Phase 1 已经落地了完整的 RBAC 数据模型（`User` / `Role` / `Permission` / `UserRole` / `RolePermission`）和 9 个权限码（含 `admin:user` 与 `admin:role`），以及 seed 数据（admin / researcher / viewer 三角色）。但目前**没有任何管理界面**——增删用户、分配角色、修改密码、重置他人密码等都只能在 MySQL CLI 里直接改 `User` 表。

随着 Phase 6/7/8 落地，多人协作场景即将出现（多人研究、回测、共享自选股），需要一个 admin 能直接操作的 UI，避免每次都连数据库。

`/me` 个人资料页同时支持自服务改密、改 displayName / email，不必每次都找 admin。

## 2. 目标 / 非目标

### 2.1 目标（本 phase 交付）

| # | 功能 | 入口 | 权限 |
|---|---|---|---|
| G1 | 列出所有用户 | `/users` | `admin:user` |
| G2 | 创建新用户（设初始密码） | `/users` 表头「+ 新建用户」 | `admin:user` |
| G3 | 编辑用户：displayName / email / isActive / 角色 | `/users` 行「编辑」 | `admin:user` |
| G4 | 重置他人密码（admin 直接覆盖） | `/users` 行「重置密码」 | `admin:user` |
| G5 | 硬删除用户（cascade 删 Session/UserRole/UserWatchlist） | `/users` 行「删除」 | `admin:user` |
| G6 | 启/禁切换 | `/users` 行开关 | `admin:user` |
| G7 | 用户自服务：查看自己资料 | `/me` | 任何登录用户 |
| G8 | 用户自服务：改 displayName / email | `/me` | 任何登录用户 |
| G9 | 用户自服务：改密码（需验证当前密码） | `/me` | 任何登录用户 |

### 2.2 非目标（明确不做，留待后续 phase）

- **Role / Permission CRUD UI**：seed 已固定 3 角色 + 9 权限，写死在 seed.ts 即可。需要时再做（届时对应 `admin:role` 权限码已在 seed 等着）。
- **审计日志**（谁在何时改了什么）：需要新表 + 列表页，超出本 phase 范围。
- **邮件重置密码 / 注册**：单机本地部署，无 SMTP 配置。
- **统一错误中间件**：Phase 8 T7 留下的 carryover，归 Phase 10c。本 phase 接受「未登录 → 500」的现状。
- **用户分组 / 组织架构 / SSO**：超出本平台定位。
- **批量操作**（批量启/禁、批量改角色）：YAGNI。

## 3. 架构

无 schema 改动。两条互不干扰的子路由。复用已有的 `/api/auth/me`（GET 已存在）：

```
/users  (admin 专用)              /me  (任何登录用户)
├─ src/app/(dashboard)/users/     ├─ src/app/me/
│  ├─ page.tsx                    │  ├─ page.tsx
│  └─ UsersPage.tsx (client)      │  └─ MePage.tsx (client)
└─ src/app/api/admin/users/       └─ src/app/api/auth/me/
   ├─ route.ts (GET/POST)            ├─ route.ts (PATCH 已有 GET)
   ├─ [id]/route.ts (PATCH/DELETE)   └─ password/route.ts (POST)
   └─ [id]/password/route.ts (POST)
```

`/users` 与 `/me` 物理隔离：admin 操作走 `/api/admin/*`，自服务走 `/api/auth/me/*`（已有 GET，PATCH 与 /password 子路由为本 phase 新增），权限检查分别在不同文件里完成（admin 检查 `admin:user`，自服务只检查「登录」）。**不复用新建 `/api/me/*`** —— 与现有 auth 命名空间保持一致。

### 3.1 现有可复用资产

- `platform/src/lib/auth.ts:getCurrentUser()`：自服务鉴权直接调用。
- `platform/src/lib/auth.ts:requirePermission(code)`：admin 路由用 `requirePermission("admin:user")`。
- `platform/src/lib/password.ts:hashPassword` / `verifyPassword`：所有密码哈希 / 校验。
- `platform/src/lib/seed.ts`：3 角色 + 9 权限已 seed，admin 用户密码 `admin`。
- `platform/src/app/(dashboard)/layout.tsx`：admin 页面挂载在 dashboard layout 下，复用 `DashboardShell`（含导航栏）。但 `/users` 的导航项需要新增。
- `platform/src/components/UserMenu.tsx`：顶部右上角用户菜单，需要新增「个人资料」入口。

## 4. 组件

### 4.1 `/users` 页面

- 表格列：用户名、displayName、email、状态（Switch 组件，切换 isActive）、角色 tags、操作（下拉：编辑 / 重置密码 / 删除）
- 表头：「+ 新建用户」按钮
- 状态筛选：active / disabled / 全部
- 「编辑」Modal：displayName / email / 角色（多选 checkbox，从 `GET /api/admin/roles` 拉已 seed 的 3 个角色）。**isActive 在表格 Switch 直接切换，不进 Modal**。
- 「重置密码」Modal：新密码（admin 直接覆盖，不验证旧密码）
- 「删除」Popconfirm：需输用户名确认（防止误删）
- 空态：「还没有用户」+「+ 新建用户」按钮
- 不分页（用户量预期 < 100；超过再加分页参数）

### 4.2 `/me` 页面

- 顶部 info 卡片（只读）：用户名 / displayName / email / 角色 tags / 创建时间
- 两块独立表单：
  1. **基本资料**：displayName + email（两个字段，PATCH `/api/auth/me`）
  2. **修改密码**：当前密码 + 新密码 + 确认新密码（POST `/api/auth/me/password`）
- 顶部右上角 `UserMenu` 现有下拉里增加「个人资料」项 → 跳 `/me`

### 4.3 权限码使用

| 路由 | 检查 |
|---|---|
| `/users` 页 | `requirePermission("admin:user")` — 无权限跳 `/dashboard` |
| `/api/admin/users/*` | `requirePermission("admin:user")` — 抛 Error → 500（接受现状） |
| `/me` 页 | `getCurrentUser()` — `null` 跳 `/login` |
| `/api/auth/me/*` | `getCurrentUser()` — `null` 返回 `NextResponse.json({error:"unauthorized"}, {status:401})` |

## 5. 数据模型

**无 schema 改动。** 复用现有 `User` / `UserRole` / `Session` / `UserWatchlist` 表。

`User` 字段（已有，全部使用）：
```prisma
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
  watchlist    UserWatchlist[]
}
```

`UserRole` 关联（已有）：M2M 表达「用户 → 多个角色」。Phase 10a 允许一个用户多角色（与 seed 一致）。

## 6. API 合约

### 6.1 `GET /api/admin/users`

**Auth**: `requirePermission("admin:user")`
**Response 200**:
```json
{
  "users": [
    {
      "id": 1,
      "username": "admin",
      "displayName": "系统管理员",
      "email": null,
      "isActive": true,
      "createdAt": "2026-08-12T10:00:00.000Z",
      "roles": ["admin"]
    }
  ]
}
```

### 6.2 `POST /api/admin/users`

**Auth**: `requirePermission("admin:user")`
**Request**:
```json
{
  "username": "alice",
  "password": "初始密码123",
  "displayName": "Alice",
  "email": "alice@example.com",
  "roles": ["researcher"]
}
```
**校验**：username `/^[a-zA-Z0-9_]{3,32}$/`，password 长度 ≥ 6，roles 是已 seed 的角色 code 数组。
**Response 200**: 同 GET，users 数组里追加新行。
**错误**：400 用户名重复 / 角色不存在 / 字段缺失；500 默认。

### 6.3 `PATCH /api/admin/users/[id]`

**Auth**: `requirePermission("admin:user")`
**Request**（部分字段皆可）：
```json
{ "displayName": "新名", "email": "x@y", "isActive": false, "roles": ["viewer"] }
```
**校验**：roles 必须是已 seed 的角色 code 数组。**禁止改 username**（若 body 含 `username` 字段，返回 400 `{error:"username immutable"}`）。**禁止改 password**（走 6.5 `/password` 端点）。
**Response 200**: 更新后的 user 对象。
**错误**：400 username 不可改 / 角色不存在；404 用户不存在；500 默认。

### 6.4 `DELETE /api/admin/users/[id]`

**Auth**: `requirePermission("admin:user")`
**业务保护**：
- 不能删除自己（`id === currentUser.id` → 400 `{error: "cannot delete self"}`）
- 不能删除最后一个拥有 `admin:user` 权限的用户（→ 400 `{error: "last admin"}`）
**Response 200**: `{ "deleted": true, "id": <id> }`
**错误**：400 业务保护 / 404 / 500。

### 6.5 `POST /api/admin/users/[id]/password`

**Auth**: `requirePermission("admin:user")`
**Request**:
```json
{ "password": "新密码456" }
```
**校验**：长度 ≥ 6。
**Response 200**: `{ "ok": true }`
**错误**：400 长度不足 / 404 / 500。

### 6.6 `GET /api/auth/me`

**Auth**: `getCurrentUser()` — `null` 返回 `{user: null}`（200，不抛错；这是 Phase 1 已存在行为）
**Response 200**:
```json
{
  "user": {
    "id": 1,
    "username": "admin",
    "displayName": "系统管理员",
    "email": null,
    "permissions": ["..."],
    "roles": ["admin"],
    "createdAt": "2026-08-12T10:00:00.000Z"
  }
}
```
注：GET 端点已存在（Phase 1），本 phase 不修改其返回结构。

### 6.7 `PATCH /api/auth/me`

**Auth**: `getCurrentUser()` — `null` 返回 401
**Request**（部分字段皆可）：
```json
{ "displayName": "改名", "email": "x@y.com" }
```
**校验**：email 简单正则 `/^[^@\s]+@[^@\s]+\.[^@\s]+$/`。username 不允许修改。
**Response 200**: `{ "user": <updated> }`
**错误**：400 email 格式 / 401 未登录 / 500 默认。

### 6.8 `POST /api/auth/me/password`

**Auth**: `getCurrentUser()` — `null` 返回 401
**Request**:
```json
{ "currentPassword": "当前", "newPassword": "新密码" }
```
**校验**：`verifyPassword(currentPassword, user.passwordHash)` 必须通过；newPassword 长度 ≥ 6。
**Response 200**: `{ "ok": true }`
**错误**：400 当前密码错误 / 长度不足 / 401 未登录 / 500 默认。
**副作用**：成功后 `prisma.session.deleteMany({ where: { userId } })`，踢掉该用户所有会话（包括自己），下次请求会重新登录。

### 6.9 辅助 `GET /api/admin/roles`

**Auth**: `requirePermission("admin:user")`
**Response 200**:
```json
{
  "roles": [
    { "code": "admin", "name": "管理员" },
    { "code": "researcher", "name": "研究员" },
    { "code": "viewer", "name": "访客" }
  ]
}
```

## 7. 错误处理

**两套错误模式**：

1. **`/api/admin/*` 路由**：使用 `requirePermission("admin:user")`，未登录/无权限时抛 Error → Next.js 默认 500（**Phase 8 现状，接受**；Phase 10c 收敛）。
2. **`/api/auth/me/*` 路由**：使用 `getCurrentUser()` 返回 null 时**直接结构化返回 401**（比 throw 更自然，因为 `getCurrentUser` 本就返回 null 不是 throw）。

UI 层的错误反馈：用 antd `message.error(e.error ?? "...")`。表单字段级校验用 antd `Form` 自带校验规则。

**业务保护错误码（必须结构化返回 400，不走 throw）**：
- 用户名重复
- 当前密码错误
- 删除自己
- 删除最后一个 admin
- username 在 PATCH 不可改
- email 格式不合法
- password 长度不足
- 角色 code 不在 seed 列表

这些由路由 try/catch 后返回 `NextResponse.json({error}, {status: 400})`。

## 8. 测试

### 8.1 自动验证

- `cd platform && npx tsc --noEmit` → exit 0
- E2E curl 矩阵：
  - 0. 登录 admin
  - 1. `GET /api/admin/users` → 含 admin 自己
  - 2. `POST /api/admin/users` 创 alice (researcher) → 200 + users 追加
  - 3. 重复创同名 alice → 400
  - 4. `POST /api/admin/users/[alice]/password` 重置 → 200
  - 5. 登出，alice 登录验证新密码
  - 6. `PATCH /api/admin/users/[alice]` 改 role → viewer
  - 7. `PATCH /api/auth/me` admin 改 displayName
  - 8. `POST /api/auth/me/password` admin 改自己密码（先 verify 当前）→ 200
  - 9. 验证 step 8 后旧密码 session 已失效
  - 10. `DELETE /api/admin/users/[alice]` → 200；alice 数据 cascade 删干净
  - 11. 删除 admin 自己 → 400 `cannot delete self`
  - 12. 删 admin 的 admin:user 角色前尝试删除 → 400 `last admin`
  - 13. 非 admin (viewer/researcher) 调用 `GET /api/admin/users` → 500（Phase 8 现状接受）

### 8.2 浏览器手测（人工）

- admin 登录 → 进入 `/users` → 看到 admin 行 + 「+ 新建用户」按钮
- 创建 alice → 表格出现新行 → 刷新仍在
- alice 登录 → 改自己 displayName + 改自己密码 → 旧密码失效
- admin 把 alice isActive=false → alice 登录失败

## 9. 文件清单

新建：
```
platform/src/app/(dashboard)/users/page.tsx
platform/src/app/(dashboard)/users/UsersPage.tsx
platform/src/app/(dashboard)/users/UserFormModal.tsx
platform/src/app/api/admin/users/route.ts
platform/src/app/api/admin/users/[id]/route.ts
platform/src/app/api/admin/users/[id]/password/route.ts
platform/src/app/api/admin/roles/route.ts
platform/src/app/me/page.tsx
platform/src/app/me/MePage.tsx
platform/src/app/api/auth/me/password/route.ts
```

修改：
```
platform/src/app/(dashboard)/DashboardShell.tsx   # 新增 /users 导航项
platform/src/components/UserMenu.tsx              # 新增「个人资料」入口
platform/prisma/seed.ts                           # 无 schema 改动，但 README 提示 Phase 10a 后 admin 默认密码应改
```

依赖：现有 `bcryptjs`、`@prisma/client`、`antd` 即可，无新 npm 包。

## 10. 风险与后续

- **风险 1**：`requirePermission` 抛错返回 500 而非 401/403。**缓解**：Phase 10c 统一错误中间件，本 phase 接受。
- **风险 2**：自服务改密后强制踢所有 session（含自己），可能造成用户改密后看到莫名跳登录页。**缓解**：改密成功后页面 `message.success("密码已修改，请重新登录")` + `setTimeout(redirect, 1500)`。
- **风险 3**：seed admin 密码是 `admin`。**缓解**：seed 末尾打印 `console.warn` 提示生产环境必须改。本 phase 不强求。
- **后续 Phase 10b 报告导出**：复用本 phase 的 `getCurrentUser()` + 角色权限检查（`report:export` 已在 seed）。
- **后续 Phase 10c 错误中间件**：把 `requirePermission`/`getCurrentUser` 的 throw 收敛为结构化 `NextResponse.json({error, code}, {status})`。

## 11. Self-Review

- ✅ 无占位符 / TBD / TODO
- ✅ API 合约 section 6 与组件 section 4 一致
- ✅ 范围聚焦（10a 仅 User CRUD + 自服务；Role / 审计 / 邮件重置明确非目标）
- ✅ 错误码歧义消除：admin 路由走 500（Phase 8 现状），/api/auth/me 路由走 401（getCurrentUser 自然返回 null）
- ✅ username/password 在 PATCH 中明确禁止（无歧义）
- ✅ isActive 在表格 Switch 而非 Modal 中切换（消除 UI 重复）
- ✅ 与 Phase 8 现状对齐（admin 接受 500，不引入新错误范式）
- ✅ 文件清单完整（10 新建 + 3 修改，无遗漏）