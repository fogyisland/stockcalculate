# A 股数据平台设计

日期：2026-08-10
项目目录：E:\\ToolDevelop\\Stock
数据资产：data/stock_list.parquet、data/daily/、data/minute_5m/

## 目标

构建一个面向个人研究和回测的本地 A 股数据平台，支持：

- 历史数据浏览（股票列表、日线、分钟线、复权）
- 选股器（多条件筛选）
- 回测引擎（向量化日线回测、参数网格）
- 因子分析（分组回测、IC、相关性）
- 实时行情（WebSocket 推送）
- 数据采集管理（Python 子进程 + 任务进度）
- 多用户 RBAC（admin / researcher / viewer）
- 本地部署（端口 9001）

## 技术栈

| 层 | 选型 | 说明 |
|---|---|---|
| 前端框架 | Next.js 15 (App Router) | 前后端一体 |
| 语言 | TypeScript | 全栈类型安全 |
| UI | Ant Design 5 | 后台风格组件（不依赖 Tailwind） |
| 图表 | ECharts 5 | K 线 / 收益 / 相关性 |
| ORM | Prisma | 类型安全 + 迁移 |
| 数据库 | MySQL 8 | 业务表（用户、策略、任务） |
| 数据查询 | DuckDB | 直接查 Parquet |
| 实时 | ws + WebSocket | 行情推送 |
| 认证 | NextAuth.js (Credentials) | session + JWT |
| 采集 | Python 子进程 (BaoStock/AKShare) | 已有脚本 |

## 部署

```text
本地 Node 服务
端口：9001
启动：pnpm dev
数据目录：./data（只读）
数据库：MySQL 8（本地）
```

## 模块清单

| 模块 | 路由 | 角色 |
|---|---|---|
| 认证 | /login, /api/auth/* | 公开 |
| 数据浏览 | /data, /data/[code] | researcher+ |
| 选股器 | /screener | researcher+ |
| 回测 | /backtest, /backtest/[id] | researcher+ |
| 因子分析 | /factors | researcher+ |
| 实时行情 | /realtime | viewer+ |
| 数据采集 | /jobs | admin |
| 用户管理 | /admin/users | admin |
| 报告中心 | /reports | researcher+ |

## 数据库 Schema

### 用户与权限

```prisma
model User {
  id           Int           @id @default(autoincrement())
  username     String        @unique
  passwordHash String
  displayName  String?
  email        String?
  isActive     Boolean       @default(true)
  createdAt    DateTime      @default(now())
  updatedAt    DateTime      @updatedAt
  roles        UserRole[]
  sessions     Session[]
}

model Role {
  id          Int              @id @default(autoincrement())
  code        String           @unique  // admin / researcher / viewer
  name        String
  users       UserRole[]
  permissions RolePermission[]
}

model Permission {
  id    Int              @id @default(autoincrement())
  code  String           @unique  // e.g. data:read, backtest:run
  name  String
  roles RolePermission[]
}

model UserRole {
  userId Int
  roleId Int
  user   User @relation(fields: [userId], references: [id])
  role   Role @relation(fields: [roleId], references: [id])
  @@id([userId, roleId])
}

model RolePermission {
  roleId       Int
  permissionId Int
  role         Role       @relation(fields: [roleId], references: [id])
  permission   Permission @relation(fields: [permissionId], references: [id])
  @@id([roleId, permissionId])
}

model Session {
  id        Int      @id @default(autoincrement())
  userId    Int
  token     String   @unique
  expiresAt DateTime
  createdAt DateTime @default(now())
  user      User     @relation(fields: [userId], references: [id])
}
```

### 回测

```prisma
model BacktestJob {
  id          Int       @id @default(autoincrement())
  userId      Int
  name        String
  strategy    String    // JSON
  universe    String    // JSON：股票池
  startDate   DateTime
  endDate     DateTime
  initialCash Float
  status      String    // pending / running / done / failed
  metrics     String?   // JSON
  error       String?
  startedAt   DateTime?
  finishedAt  DateTime?
  createdAt   DateTime  @default(now())

  trades      BacktestTrade[]
  equity      BacktestEquity[]
}

model BacktestTrade {
  id          Int      @id @default(autoincrement())
  jobId       Int
  code        String
  side        String   // buy / sell
  date        DateTime
  price       Float
  shares      Int
  amount      Float
  job         BacktestJob @relation(fields: [jobId], references: [id])
}

model BacktestEquity {
  id        Int      @id @default(autoincrement())
  jobId     Int
  date      DateTime
  equity    Float
  benchmark Float?
  drawdown  Float?
  job       BacktestJob @relation(fields: [jobId], references: [id])
}
```

### 选股模板

```prisma
model ScreenerTemplate {
  id        Int      @id @default(autoincrement())
  userId    Int
  name      String
  filters   String   // JSON
  createdAt DateTime @default(now())
}
```

### 因子

```prisma
model FactorJob {
  id        Int      @id @default(autoincrement())
  userId    Int
  name      String
  factor    String
  method    String   // group_test / ic / rank_ic
  params    String   // JSON
  status    String
  result    String?  // JSON
  createdAt DateTime @default(now())
}
```

### 采集任务

```prisma
model CollectionJob {
  id        Int      @id @default(autoincrement())
  name      String   // stock_list / daily / minute / retry_empty
  status    String   // pending / running / done / failed
  startedAt DateTime?
  finishedAt DateTime?
  total     Int      @default(0)
  done      Int      @default(0)
  failed    Int      @default(0)
  log       String?
  createdAt DateTime @default(now())
}

model CollectionLog {
  id        Int      @id @default(autoincrement())
  jobId     Int
  level     String   // info / warn / error
  message   String
  createdAt DateTime @default(now())
}
```

## 权限模型

| 角色 | 权限 |
|---|---|
| admin | 全部（含 job:run、admin:user、admin:role） |
| researcher | data:read, screener:run, backtest:run, factor:run, report:export |
| viewer | data:read, realtime:read |

权限码：

```text
data:read
screener:run
backtest:run
factor:run
realtime:read
report:export
job:run
admin:user
admin:role
```

## API 设计

```text
POST   /api/auth/login
POST   /api/auth/logout
GET    /api/auth/me

GET    /api/stocks?market=&industry=&page=&pageSize=
GET    /api/stocks/:code
GET    /api/stocks/:code/daily?start=&end=&adjust=
GET    /api/stocks/:code/minute?period=&date=

POST   /api/screener/run
GET    /api/screener/templates
POST   /api/screener/templates
DELETE /api/screener/templates/:id

POST   /api/backtest/run
GET    /api/backtest
GET    /api/backtest/:id
GET    /api/backtest/:id/trades
GET    /api/backtest/:id/equity

GET    /api/factors
POST   /api/factors/group-test
POST   /api/factors/ic

GET    /api/realtime/quote/:code
WS     /api/realtime/ws?codes=

GET    /api/jobs
POST   /api/jobs/:name/run
POST   /api/jobs/:name/retry
GET    /api/jobs/:id/logs

GET    /api/admin/users
POST   /api/admin/users
PUT    /api/admin/users/:id
DELETE /api/admin/users/:id

GET    /api/admin/roles
PUT    /api/admin/roles/:id/permissions
```

## 数据访问层

### DataService（DuckDB + Parquet）

```typescript
class DataService {
  // 加载数据目录配置
  static init(dataDir: string)

  // 查询股票列表
  listStocks(filter?: StockFilter): Promise<Stock[]>

  // 查询单只日线
  getDaily(code: string, start: string, end: string, adjust: 'qfq'|'hfq'|''): Promise<DailyBar[]>

  // 查询单只分钟线
  getMinute(code: string, period: '5'|'10', date?: string): Promise<MinuteBar[]>

  // 多只横截面
  getCrossSection(date: string, fields: string[]): Promise<DailyBar[]>

  // SQL 直接查询（供研究使用）
  query(sql: string): Promise<any[]>
}
```

DuckDB 连接在 Node 进程内单例，所有 API 共用。

### 回测引擎（向量化）

```typescript
class BacktestEngine {
  // 加载数据（从 DuckDB）
  loadUniverse(codes: string[], start: string, end: string): Promise<void>

  // 执行策略
  run(strategy: Strategy): Promise<BacktestResult>

  // 评估指标
  computeMetrics(equity: number[]): Metrics
}
```

策略接口：

```typescript
interface Strategy {
  name: string
  init?(ctx: Context): void
  onBar(ctx: Context, bar: Bar): Signal | void
  onClose?(ctx: Context): void
}

type Signal =
  | { action: 'buy'; code: string; shares?: number; cashPct?: number }
  | { action: 'sell'; code: string; shares?: number; ratio?: number }
```

第一版内置：

- 双均线（MA Cross）
- 动量（N 日涨幅）
- 海龟通道
- 因子打分（多因子等权）

### 实时行情（WebSocket）

```typescript
class QuoteService {
  start()
  stop()
  subscribe(ws: WebSocket, codes: string[])
  unsubscribe(ws: WebSocket, codes: string[])
  onQuote(handler: (q: Quote) => void)
}

interface Quote {
  code: string
  name: string
  price: number
  open: number
  high: number
  low: number
  volume: number
  amount: number
  timestamp: number
}
```

服务端每 3 秒拉取一次订阅列表的行情，推送给订阅者。

### 采集任务（child_process）

```typescript
class JobService {
  list(): CollectionJob[]
  async run(name: string): Promise<number>
  async retry(name: string): Promise<number>
  getLogs(jobId: number): CollectionLog[]
}
```

启动方式：

```typescript
import { spawn } from 'child_process'

const proc = spawn('python', ['download_daily.py'])
proc.stdout.on('data', line => parseAndLog(jobId, line))
```

## 项目结构

```
E:\ToolDevelop\Stock\
├─ data/                       # 已有数据
├─ docs/
├─ scripts/                    # 已有 Python 脚本
│  ├─ download_stock_list.py
│  ├─ download_daily.py
│  ├─ download_minute.py
│  ├─ inspect_daily_retry2.py
├─ platform/                   # 新建 Next.js 工程
│  ├─ prisma/
│  │  └─ schema.prisma
│  ├─ src/
│  │  ├─ app/
│  │  │  ├─ (auth)/
│  │  │  │  └─ login/
│  │  │  ├─ (dashboard)/
│  │  │  │  ├─ data/
│  │  │  │  ├─ screener/
│  │  │  │  ├─ backtest/
│  │  │  │  ├─ factors/
│  │  │  │  ├─ realtime/
│  │  │  │  ├─ jobs/
│  │  │  │  ├─ reports/
│  │  │  │  └─ admin/
│  │  │  ├─ api/
│  │  │  │  ├─ auth/
│  │  │  │  ├─ stocks/
│  │  │  │  ├─ screener/
│  │  │  │  ├─ backtest/
│  │  │  │  ├─ factors/
│  │  │  │  ├─ realtime/
│  │  │  │  ├─ jobs/
│  │  │  │  └─ admin/
│  │  │  ├─ layout.tsx
│  │  │  └─ page.tsx
│  │  ├─ components/
│  │  ├─ lib/
│  │  │  ├─ auth.ts
│  │  │  ├─ rbac.ts
│  │  │  ├─ data-service.ts
│  │  │  ├─ backtest/
│  │  │  ├─ quote-service.ts
│  │  │  └─ job-service.ts
│  │  └─ types/
│  ├─ public/
│  ├─ .env
│  ├─ next.config.mjs
│  ├─ package.json
│  └─ tsconfig.json
└─ package.json                 # 工作区根（可选）
```

## 关键依赖

```json
{
  "dependencies": {
    "next": "^15.0.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
    "antd": "^5.20.0",
    "@ant-design/icons": "^5.5.0",
    "@ant-design/nextjs-registry": "^1.0.0",
    "echarts": "^5.5.0",
    "echarts-for-react": "^3.0.2",
    "@prisma/client": "^5.20.0",
    "next-auth": "^4.24.0",
    "bcryptjs": "^2.4.3",
    "ws": "^8.18.0",
    "duckdb": "^1.1.3",
    "zod": "^3.23.0",
    "dayjs": "^1.11.0"
  },
  "devDependencies": {
    "prisma": "^5.20.0",
    "typescript": "^5.6.0",
    "@types/node": "^22.0.0",
    "@types/react": "^19.0.0",
    "@types/ws": "^8.5.0"
  }
}
```

## 数据库迁移

```bash
cd platform
npx prisma init
npx prisma migrate dev --name init
```

初始数据：

```typescript
// seed.ts
const admin = await prisma.user.create({
  data: {
    username: 'admin',
    passwordHash: bcrypt.hash('admin', 10),
    displayName: '管理员',
    roles: { create: [{ role: { connect: { code: 'admin' } } }] }
  }
})
```

种子角色与权限：

```typescript
const permissions = ['data:read', 'screener:run', 'backtest:run', 'factor:run', 'realtime:read', 'report:export', 'job:run', 'admin:user', 'admin:role']
// admin: 全部
// researcher: data:read, screener:run, backtest:run, factor:run, report:export
// viewer: data:read, realtime:read
```

## 开发阶段

| 阶段 | 内容 | 验证 |
|---|---|---|
| 1 | 初始化 Next.js + Prisma + Ant Design，能跑通登录页 | 登录成功 |
| 2 | 认证 + RBAC | 不同角色看到不同菜单 |
| 3 | DataService + 股票列表页 | 列表能加载 |
| 4 | K 线页（ECharts） | 单只 K 线能展示 |
| 5 | 选股器 | 简单筛选能跑 |
| 6 | 回测引擎 + 看板 | 双均线策略能跑出结果 |
| 7 | 因子分析 | 分组回测 IC 看板 |
| 8 | 实时行情 WebSocket | 订阅后能收到推送 |
| 9 | 采集任务管理 | 能触发 Python 脚本、看日志 |
| 10 | 用户管理 + 报告导出 | admin 能增删改查 |

## 验证标准

每阶段完成后需要：

1. **TypeScript 编译通过**：`pnpm tsc --noEmit`
2. **数据库迁移成功**：`pnpm prisma migrate dev`
3. **关键路径测试**：写最小 Playwright 或 vitest 验证 API 和 UI
4. **手工验证**：开发者跑一遍核心流程，记录截图或日志

## 不在范围内

- **生产部署 / HTTPS / 反向代理**：仅本地 9001 端口
- **多租户 / 多机构**：单实例
- **实盘交易**：只做研究和回测
- **高频 tick 数据**：仅做 5/10 分钟
- **消息通知 / 邮件 / Webhook**：暂不实现
- **数据导入/导出（Excel）**：暂不实现

## 风险与对策

| 风险 | 对策 |
|---|---|
| DuckDB Node 绑定安装复杂 | 准备好 fallback：调用 `duckdb` CLI |
| 实时行情源限流 | 多源 fallback（Akshare → Tushare） |
| Python 子进程跨平台问题 | spawn 时不指定 shell，使用绝对路径 |
| Parquet 文件名带中文 | 股票代码只用数字，前端按 code 显示名称 |
| WebSocket 频繁推送压力大 | 服务端去重 + 3 秒间隔 |
| 回测结果大 | 收益曲线按日存储，前端懒加载 |
