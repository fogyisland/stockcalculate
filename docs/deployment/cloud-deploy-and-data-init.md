# 云端部署与数据初始化指南

> 适用版本：`ffef7bf`（`feat(admin): database initialization page and idempotent data seed`）
> 适用范围：将本平台部署到云服务器后，通过后台「数据初始化」页面把业务数据与文件产物幂等写入 MySQL。

---

## 0. 生成部署包（Up/）

```bash
python scripts/package_up.py            # 生成 Up/ 部署包（默认先跑质量门禁）
python scripts/package_up.py --include-daily   # 额外把 data/daily 打进包里（+1.2 GiB）
```

脚本会**先在本地跑完质量门禁**（`npm run lint` → `npx tsc --noEmit` → `npm test`，
任一步失败即中止、不生成部署包），再整理出 `Up/`：

| 路径 | 内容 | 体积 |
|---|---|---|
| `Up/`锛堝簲鐢ㄦ牴锛歱ackage.json / src/ / prisma/锛?| 平台源码（不含 `node_modules` / `.next` / `.env`） | 1.4 MB |
| `Up/scripts/` | Python 因子流水线 + 报告字体 `NotoSansSC-Regular.ttf` | 18.2 MB |
| `Up/docs/` | 本文档副本 `cloud-deploy-and-data-init.md` | 12 KB |
| `Up/data/` | `stock_list.csv/.parquet` + `factor_models/` + `factors/backtest/` + `adjust_factors/` + 分钟线样本 | ~14 MB |
| `Up/prisma/seed-snapshots/` | 采集数据快照（含 72.5 万行每日因子值） | 9.1 MB |
| `Up/sync-data.sh` / `.ps1` | 单独同步 `data/daily`（1.2 GiB，未随包携带） | < 1 KB |
| `Up/README.md` / `MANIFEST.txt` | 包说明与逐文件体积清单 | ~26 KB |
| 合计 | 349 个文件 | **≈ 33 MB** |

`Up/` 是**生成产物**（已写入 `.gitignore`，不入 Git），用 rsync/scp 把整个目录推到服务器即可；
服务器只负责构建与启动，不跑 lint / tsc / test。

---

## 1. 本次新增内容

| 类型 | 路径 | 说明 |
|---|---|---|
| 页面 | `src/app/(dashboard)/admin/init/page.tsx` | 服务端入口，校验 `report:config`，无权限跳转 `/dashboard` |
| 页面 | `src/app/(dashboard)/admin/init/InitPage.tsx` | 客户端界面：表状态、源统计、步骤说明、执行结果、执行进度 |
| 接口 | `src/app/api/admin/init/route.ts` | `GET` 状态、`POST` 执行，均需 `report:config` |
| 核心逻辑 | `src/lib/init-seed.ts` | 编排、并发锁、步骤元数据、进度与最近一次执行结果 |
| 核心逻辑 | `src/lib/init-seed-steps.ts` | 7 个幂等 seed 步骤 |
| 核心逻辑 | `src/lib/init-seed-sources.ts` | 扫描 `data/` 与模型/回测产物，DuckDB 计算股票池 |
| 核心逻辑 | `src/lib/init-seed-snapshots.ts` | 读取并导入 `prisma/seed-snapshots/*.json.gz` |
| 核心逻辑 | `src/lib/init-seed-catalog.ts` | 内嵌 RBAC 与 39 个因子定义 |
| 核心逻辑 | `src/lib/init-seed-calc.ts` | 纯函数（指标复刻、日期/代码归一化等） |
| 核心逻辑 | `src/lib/init-seed-types.ts` | 前后端共享类型 |
| 测试 | `src/lib/__tests__/init-seed-calc.smoke.ts` | 纯函数冒烟测试（已接入 `npm test`） |
| 数据 | `prisma/seed-snapshots/*.json.gz` | 4 个采集数据快照（公告/监管/情绪/因子值） |
| 工具 | `scripts/export_seed_snapshots.py` | 从当前 MySQL 重新导出快照 |

菜单入口：`管理配置 → 数据初始化`（`DashboardShell.tsx` 的 `MENU_GROUPS` 与 `PAGE_TITLES` 已更新）。

---

## 2. 文件大小

### 2.1 新增代码与快照（不含依赖、不含构建产物）

| 文件 | 大小 (B) |
|---|---|
| `src/lib/init-seed-steps.ts` | 21,760 |
| `src/app/(dashboard)/admin/init/InitPage.tsx` | 14,987 |
| `src/lib/init-seed-sources.ts` | 13,108 |
| `src/lib/init-seed.ts` | 12,883 |
| `src/lib/init-seed-snapshots.ts` | 10,791 |
| `src/lib/init-seed-catalog.ts` | 7,975 |
| `src/lib/init-seed-calc.ts` | 7,643 |
| `src/lib/__tests__/init-seed-calc.smoke.ts` | 4,268 |
| `scripts/export_seed_snapshots.py` | 2,914 |
| `src/lib/init-seed-types.ts` | 2,162 |
| `src/app/api/admin/init/route.ts` | 975 |
| `src/app/(dashboard)/admin/init/page.tsx` | 381 |
| `prisma/seed-snapshots/`（4 个 `.json.gz`） | 148,365 |
| **合计** | **≈ 242 KB** |

### 2.2 决定"种子是否完整"的数据文件（通常已在云端）

| 数据 | 体积 | 用途 | 缺失后果 |
|---|---|---|---|
| `data/daily/`（4,599 个 parquet） | 1.18 GiB | 股票池 Top 1000 + 每日因子回填 | 股票池步骤显示"无源"并跳过；重训无法产出模型 |
| `data/factor_models/`（`.cbm` + `_metrics.json`） | 8.0 MB | 模型产物登记（现为 v1 + v2 两版） | 模型步骤跳过 |
| `data/factors/backtest/bt_*` | 0.4 MB | 40 条回测结果 | 回测步骤跳过 |
| `data/stock_list.csv` / `.parquet` | 0.5 MB | 股票名称；parquet 是数据接口硬依赖 | csv 缺失名称列写空；parquet 缺失全部数据接口不可用（已随包） |
| `data/adjust_factors/` | 5.7 MB | qfq/hfq 复权 K线 | 缺失时静默退化为不复权（已随包） |
| `data/minute_5m/` `minute_10m/` | 1.5 MB | 分钟图样本 | 缺失时分钟接口返回空数组（已随包） |
| `data/derived/` | — | 选股快照缓存 | 由平台自动重建 |

> `prisma/seed-snapshots/daily-factors.json.gz`（9.0 MB / 72.5 万行）
> 已随包携带每日因子历史，因此云端初始化后**无需再跑回填**即可直接重训与预测。

依赖未发生变化（`package.json` 仅新增一行测试脚本），**无需安装新依赖**。

---

## 3. 部署步骤

### 3.0 服务器前置条件（部署前逐项确认）

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 18（推荐 20/22 LTS） | `npm ci` / `npx next build` / `npm start` 均需要 |
| MySQL | 8.x | 库必须已创建；21 张业务表由 `npx prisma migrate deploy` 建立 |
| Python | 3.10+ | **运行时必需**：行情守护进程、因子流水线（backfill/retrain/predict/backtest）、报告生成、因子分析接口均以子进程调用 Python |
| Python 依赖 | `scripts/requirements.txt` | 装进应用根的 `.venv`（Ubuntu 24.04 有 PEP 668，禁止直接 `pip install` 到系统）；见 3.4 |
| 端口 | 3855 | 页面 + API + `/realtime/ws` + `/healthz` 共用同一端口；需在安全组/防火墙放行 |
| 磁盘 | ≥ 10 GB | `data/daily` 1.2 GiB + `node_modules` 约 0.5 GB + `.next` 约 0.2 GB + MySQL 数据 |
| 内存 | ≥ 4 GB（8 GB 更稳） | DuckDB 扫描 parquet 与 LightGBM 训练是内存大户 |
| 出网 | 需能访问 akshare / baostock / 行情源 | 必要时在「管理配置 → 网络代理」配置，或设 `STOCK_PROXY_URL` |
| 进程守护 | systemd / pm2 | `npm start` 退出即服务中断 |

### 3.1 服务器目录布局（硬约束）

应用根 == 仓库根（扁平化结构），`data/`、`scripts/` 必须与应用根**平级**：

```
/opt/stock/            ← 应用根（package.json 在这一层）
├── src/  prisma/  server.ts  package.json
├── scripts/      ← PYTHONPATH 指向这里
├── data/         ← Up/data + 同步过来的 data/daily
└── docs/
```

应用根由 `server.ts` 注入 `APP_ROOT` 环境变量、`src/lib/app-paths.ts` 统一解析，
与进程启动目录无关；`data/` 或 `scripts/` 缺失会让股票池 / 模型 / 回测步骤显示
「无源」并跳过，Python 子进程也会静默失效。

### 3.2 同步 data/daily 的参数语义

`Up/sync-data.sh` / `Up/sync-data.ps1` 的第一个参数是**远端仓库根**，
脚本内部会自行拼上 `data/daily`：

```bash
# ✅ 正确：仓库根（同时包含 package.json 与 data/ 的那一层）
bash Up/sync-data.sh user@cloud-host /opt/stock

# ❌ 错误：会得到 /opt/stock/data/data/daily，初始化页提示「无源」
bash Up/sync-data.sh user@cloud-host /opt/stock/data
```

### 3.3 执行命令

```bash
cd /opt/stock
npm ci                                     # 依赖未变，可跳过；切勿带 NODE_ENV=production
npx prisma generate                        # 生成 Prisma Client
npx prisma migrate deploy                   # 本次 schema 无变更；全新库必须执行以建 21 张表
npm run seed:if-empty                      # 空库创建默认账号；已有账号完全跳过（不改密码）

npm run build                              # 只做 next build，服务器端不跑质量校验
npm run start:prod                        # tsx server.ts --prod --port 3855（端口显式固定）
```

> `npm run start:prod` 与 `npm start` 等价（都是生产模式），区别是前者用
> `--port 3855` 显式钉住端口，不依赖环境变量 `PORT`，Windows / Linux 行为一致。

> **首登死锁提示**：全新库 `migrate deploy` 只建表不建账号，而 `/admin/init`
> 需要登录后才能访问。必须先执行 `npm run seed:if-empty`（空库时创建
> admin/admin、viewer/viewer），登录后立即在「个人中心」修改默认密码。

若云端不使用 git，而是 rsync/scp 同步文件，请同步应用根下的全部路径
（`package.json`、`src/`、`prisma/`、`server.ts`、`scripts/`、`data/`）。

### 3.4 首次环境初始化（`.env` / 虚拟环境 / Python 依赖 / 管理员 / 播种）

部署包**不携带** `.env` 与 `.venv`，这两样必须在服务器上生成。
提供两条等价路径，共用同一套实现（`src/lib/env-setup.ts` 等）：

**A. 页面向导（推荐，免登录、全程不用 SSH、不用重启）**

```bash
cd /opt/stock
npm ci && npx prisma generate && npm run build
npm run start:prod
# 启动日志里会打印：
#   ========== 站点未完成初始化 ==========
#   数据库不可用（未配置 DATABASE_URL，或连接串写好但数据库连不上），
#   全站请求已熔断到初始化向导
```

此时**全站熔断**：除 `/init`、`/api/init`、静态资源与 `/healthz` 外，页面请求一律 302 跳
`/init`，API 请求返回 503，WebSocket 升级被拒。浏览器打开 `http://<主机>:3855/init`
（或任意地址，会自动跳过来），按四步走完。

> 向导是**分页**的：一次只渲染当前步骤的输入操作，顶部 `Steps` 与底部「上一步 / 下一步」切换；
> 当前步骤成功后自动翻到下一步；进度以服务端状态为准（`GET /api/init`），刷新浏览器仍停在
> 第一个未完成步骤。未完成的步骤不允许往前跳（顶部 Steps 点击无效），「完成」页需
> 数据库与管理员两步就绪，数据播种可跳过稍后补做。

> 判定规则（`src/lib/init-guard.ts`）：没有 `DATABASE_URL` → 未初始化；`.env` 里有
> `INIT_COMPLETED=1` → 已初始化；否则查数据库 —— 有账号算已初始化、没有账号算未完成、
> **连不上（库不存在 / 密码错 / 3306 没放行）也算未初始化**，`/` 同样自动跳 `/init`。
>
> ⚠️ 因此「数据库抖动时重启」也会把站点熔断到向导；已完成初始化的站点因为 `.env` 里
> 留有 `INIT_COMPLETED=1` 不会受影响。

1. **数据库连接** —— 填 MySQL 连接串 → 先测连通性，再写 `.env`、热加载到当前进程，
   最后跑 `prisma migrate deploy` 建表（写错连接串不会污染 `.env`）；
2. **Python 环境** —— 「一键准备」后台创建 `.venv`、安装 `scripts/requirements.txt`、
   写入 `PYTHON_BIN` 并**热加载**（页面可随时关闭，进度下次打开继续显示）；
3. **管理员账号** —— 填用户名 / 密码创建管理员（同时补齐权限与角色，并停用口令公开的
   内置 `admin` / `viewer` 账号；用户名填 `admin` 时直接覆盖其口令）；
4. **数据播种** —— 执行 RBAC / 因子目录 / 模型产物 / 股票池 / 回测 / 定时任务 / 快照
   七个步骤（幂等，可重复点，失败步骤会给出具体错误）。

最后翻到「完成」页点「完成初始化并进入登录页」：写入 `INIT_COMPLETED=1`、解除全站熔断、封禁 `/init`
与 `/api/init`、补启动后台任务调度与实时行情守护进程，然后自动跳到 `/login`。
**整个过程不需要重启服务**（配置热加载：Prisma 客户端按当前 `DATABASE_URL` 惰性创建，
守护进程每次 spawn 时读取 `PYTHON_BIN`）。

> 访问控制：向导**不需要任何口令**，在初始化完成前对所有来源开放；
> 初始化完成后入口整体封禁（页面 302 `/login`、API 403），之后的环境维护走
> 「管理配置 → 环境初始化」（`/admin/env`，需 `report:config` 权限）。
>
> ⚠️ 代价：初始化完成之前，任何能访问该端口的人都能写 `.env`、触发依赖安装、创建管理员。
> 请在受控网络（内网 / VPN / 安全组白名单）内完成首次部署，
> 或先手工写好 `.env` 再对外开放端口。

**B. 命令行（SSH 即可）**

```bash
cd /opt/stock
npm run setup -- --check          # 只读自检，不改任何东西
npm run setup                     # .env → venv → pip → 写入 PYTHON_BIN → migrate → seed
npm run setup -- --skip-migrate   # 只准备环境，不动数据库
npm run setup -- --database-url "mysql://user:pass@127.0.0.1:3306/stock_platform"
```

全部步骤幂等：已存在的 `.env` 键、已创建的 `.venv`、已装好的依赖都会被跳过。

### 坑 6：实时行情不会在环境就绪前启动

守护进程（`scripts/realtime_daemon.py`）与 Python 桥接（`ws://localhost:8765`）
都依赖 akshare / websockets 等包。**环境没就绪时两者都不会启动，也不会连接**：

- `server.ts` 启动时用 `src/lib/realtime-env-gate.ts` 只读探测解释器与关键依赖；
- 未就绪 → 只初始化守护进程管理器（状态接口可用），不拉起进程、不连桥接，
  因此首次部署不会再看到 `[python-bridge] connect ECONNREFUSED 127.0.0.1:8765` 刷屏；
- 向导第 2 步写完 `PYTHON_BIN` 后会**通知服务端重新评估闸门**（`src/lib/runtime-env.ts`），
  就绪即自动拉起守护进程与桥接，**无需重启服务**；
- 「行情守护」页手动启动/重启也会被同一道闸门拦截，并给出明确原因；
- 需要彻底关闭自动启动时设 `REALTIME_AUTOSTART=0`（页面仍可手动启动）。

### 坑 7：旧版本残留文件会让构建失败并吃满 CPU

解包 / rsync **只覆盖、不删除**。上一版里被改名或删除的文件会留在服务器上，被
`next build` 当成有效路由一起编译 —— 旧文件引用已改名的字段就会直接报类型错误，
例如从 `/setup` 改名为 `/init` 后残留的 `src/app/setup/SetupWizard.tsx`：

```
Type error: Property 'setup' does not exist on type 'EnvStatusResponse ...'
```

处理方式：

- 解包后执行一次包内脚本（在应用根目录），它依据 `MANIFEST.txt` 对
  `src/`、`scripts/`、`prisma/`、`public/` 做差集清理，只删残留，绝不碰
  `.env` / `.venv` / `node_modules` / `data`：

  ```bash
  cd /www/stock
  bash scripts/prune_stale.sh --check   # 先看要删什么
  bash scripts/prune_stale.sh           # 确认后执行删除
  rm -rf .next                          # 旧构建产物一并清掉
  ```

- 用 `scripts/deploy_up.sh` 部署时脚本会自动做这一步；
- 手工解包也可以先删旧目录再解包：

  ```bash
  cd /www/stock
  rm -rf src/app/setup src/app/api/setup src/lib/setup-guard.ts .next
  ```

### 坑 8：收敛构建并发（小规格云主机必看）

`next build` 默认按 CPU 核数开 worker，内置的 ESLint 与类型检查还会再起进程，
小规格机器上容易把 CPU / 内存打满。可用环境变量收敛（只影响构建，不改产物）：

| 变量 | 作用 | 默认 |
|---|---|---|
| `NEXT_BUILD_CPUS` | 构建并发 worker 数 | CPU 核数 |
| `NEXT_BUILD_WORKER_THREADS` | 设为 `0` 关闭 worker 线程，改用子进程（更省内存） | 开启 |
| `NEXT_BUILD_SKIP_CHECKS` | 设为 `1` 跳过构建内置 ESLint 与类型检查 | 不跳过 |
| `NEXT_BUILD_TASKSET` | 钉在指定核上（如 `0,1`），硬性 CPU 上限 | 不绑核 |
| `NEXT_BUILD_NICE` | `nice` 优先级（越大越让路给线上服务） | `10` |

```bash
NEXT_BUILD_CPUS=2 NEXT_BUILD_SKIP_CHECKS=1 NEXT_BUILD_TASKSET=0,1 \
  NODE_OPTIONS=--max-old-space-size=4096 npx next build
```

跳过内置检查是安全的：质量门禁（lint + tsc + test）已在**本地打包前**由
`scripts/package_up.py` 强制跑完，服务器只负责构建与运行。
`scripts/deploy_up.sh` 默认就带上 `NEXT_BUILD_CPUS=2`、`NEXT_BUILD_SKIP_CHECKS=1`
与 `nice -n 10`；机器很小时再加 `NEXT_BUILD_TASKSET=0,1` 绑核。

另外两点很关键：

- **服务器上不要跑 dev**（`npm run dev` / `tsx server.ts` 不带 `--prod`）：dev 模式
  按需编译，请求一来就编译，CPU 长期飙高。必须 `npm run build` 后用
  `npm run start:prod`。
- **只构建一次**：`.next` 产物可直接复用，改代码才需要重新构建。

### 坑 1：服务器端不要跑质量校验（已从 build 链路移除）

`package.json` 早期把 `prebuild = npm run validate` 挂在 `build` 上，导致服务器
`npm run build` 会连带跑 ESLint 与两个 Python 测试，在云端（尤其用 pnpm 安装、
依赖版本与 lockfile 漂移时）直接失败，例如：

```
Error: Cannot read config file: .../eslint-config-next/index.js
Error: Failed to patch ESLint because the calling module was not recognized.
```

现已移除 `prebuild`：`npm run build` 只做 `next build`。质量门禁
（lint + tsc + test）由本地 `python scripts/package_up.py` 在**生成部署包之前**
强制执行，任一失败即禁止打包 —— 符合「质量验证在本地完成，服务器只负责运行」。

> 服务器端仍需 Python 3.10+ 与 `scripts/requirements.txt`：行情守护进程、因子
> 流水线、报告生成、因子分析接口都以子进程调用 Python。这里说的是**构建期**
> 不再依赖 Python。

### 坑 2：数据目录的相对位置

应用根由 `server.ts` 注入的 `APP_ROOT` 决定，因此：

- `data/` 必须位于应用根的**同一级**（与 `package.json` 平级）；
- `scripts/` 同样必须与应用根平级（`PYTHONPATH` 指向它）。

否则股票池 / 模型 / 回测三个步骤会显示"无源"并跳过（页面 warnings 会明确说明）。

### 坑 3：数据库连接与账号

- 应用根的 `.env` 中 `DATABASE_URL` 需指向云端 MySQL（示例：`mysql://user:pass@127.0.0.1:3306/stock_platform`）。
- 初始化页面需要 `report:config` 权限才能访问；RBAC 步骤会自动补齐 `admin` / `viewer` 账号的角色与权限关联，**但不会修改已有账号密码**。若云端 admin 账号密码与本地不同，请用云端实际密码登录。

### 坑 4：`npm ci` 时不要带 `NODE_ENV=production`

npm 在 `NODE_ENV=production` 下会自动 `--omit=dev`，于是 `tsx`、`typescript`、
`prisma` CLI 装不上——`npm run start:prod`（`tsx server.ts --prod --port 3855`）
立即崩溃，`next build` 的类型检查也无法完成。`NODE_ENV=production` 只在**运行**
阶段设置。

### 坑 5：必须用 `npm ci` 装依赖，不要用 pnpm

服务器日志里出现 `node_modules/.pnpm/eslint-config-next@15.5.31_...` 说明依赖是
用 **pnpm** 装的：它不读 `package-lock.json`，按 `^` 范围解析到最新版本，于是
`eslint-config-next` 从锁定的 `15.1.11` 漂到 `15.5.31`，并与
`@rushstack/eslint-patch` 冲突（"Failed to patch ESLint because the calling
module was not recognized"）。这类漂移同样会让 `next` / `postcss` / `sharp` 等
安全补丁版本失效。

```bash
rm -rf node_modules            # 清掉 pnpm 布局
NODE_ENV=development npm ci --include=dev   # 严格按 package-lock.json 安装
npm audit                      # 期望：found 0 vulnerabilities
```

### 依赖安全基线（2026-12-18 审计后）

`npm audit` 期望 **0 vulnerabilities**。当前关键版本：

| 包 | 版本 | 说明 |
|---|---|---|
| `next` | 15.5.31 | 15.x 最后一个安全补丁分支（修复多项 RCE / 缓存投毒） |
| `postcss` | 8.5.35 | 通过 `overrides` 强制，绕开 next 传递依赖的旧版 |
| `ws` | 8.23.3 | 修复自动 pong 内存耗尽 DoS |
| `sharp` | 0.35.6 | libvips / libheif / librsvg CVE |
| `source-map-js` | 1.3.0 | 事件循环 DoS |
| `semver` | 7.8.6 | ReDoS |
| `zod` | 4.6.7 | 越界集合校验内存耗尽（登录接口 schema 已验证兼容） |
| `echarts` | 6.1.0 | XSS（`echarts-for-react` peer 已允许 ^6） |
| `concurrently` | 10.1.0 | 传递依赖 `shell-quote` 命令注入 |

---

## 4. 执行初始化

1. 浏览器打开 `http://<云端IP>:3855/`，用 admin 登录。
2. 进入 **管理配置 → 数据初始化**（`/admin/init`）。
3. 页面确认三块信息：
   - 顶部指标卡：数据表数量、数据库总行数、可初始化步骤数、种子快照行数、日线 parquet 数等；
   - 「初始化步骤」表：每一步的说明、数据来源、预计数量、可用性；
   - 「数据库表状态」表：20 张业务表的当前行数与是否可初始化。
4. 点击右上角 **开始初始化** → 二次确认（Popconfirm）→ 执行。
5. 执行期间页面显示当前步骤与进度条（每 1.5 秒轮询一次 `GET /api/admin/init`）。
6. 完成后在「最近一次执行」表查看每步的 新增 / 更新 / 跳过 / 合计 / 耗时 / 说明。

### 7 个步骤与幂等策略

| # | 步骤 | 来源 | 幂等策略 |
|---|---|---|---|
| 1 | 账号与权限（RBAC） | `prisma/seed.ts`（内嵌） | 权限/角色 upsert；账号仅在缺失时创建，**不改密码**；补齐缺失的角色权限与用户角色关联 |
| 2 | 因子目录 | `seed_factor_catalog.py`（内嵌 39 条） | 已存在则仅更新定义字段，保留 `enabled` 开关与 `createdAt` |
| 3 | 模型产物 | `data/factor_models/*_metrics.json` | 按版本 upsert；最新版本置 `isActive=1` |
| 4 | 股票池（Top 1000） | `data/daily/*.parquet` + `data/stock_list.csv` | DuckDB 复刻 `universe.py` 口径；按 `(weekStart, code)` upsert |
| 5 | 回测结果 | `data/factors/backtest/bt_*/*.parquet` | 按 `runId = <目录>_<策略>` upsert；指标复刻 `backtest.py::_metrics`；**模型版本按运行时点匹配**（历史回测不会被改成当前 active 模型） |
| 6 | 因子定时任务 | `src/lib/factor-jobs.ts` | 调用 `ensureFactorCrons()`，8 条 Cron 已存在即跳过 |
| 7 | 采集数据快照 | `prisma/seed-snapshots/*.json.gz` | `skipDuplicates` 仅补齐缺失行，已有行不覆盖（当前 729,719 行） |

### 耗时与并发

- 单轮约 **30 秒**（股票池扫描 1.18 GiB parquet 约 20–25 秒；4 vCPU / 8 GB 机型可接受）。
- 执行期间并发再次触发：第二个请求返回 `409 already running`（前端提示"操作冲突，请刷新后重试"）。
- 重复执行：所有步骤 `新增=0`，仅"跳过"计数增长，数据库内容不变（本地已验证两轮）。

---

## 5. 执行后校验

```bash
# 1) 进程存活
curl -s http://127.0.0.1:3855/healthz

# 2) 登录并取 Cookie
curl -s -c /tmp/sp_cookie.txt -X POST http://127.0.0.1:3855/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"<云端密码>"}'

# 3) 查看各表行数与步骤可用性
curl -s -b /tmp/sp_cookie.txt http://127.0.0.1:3855/api/admin/init

# 4) 手工触发一次（幂等，可安全重跑）
curl -s -b /tmp/sp_cookie.txt -X POST http://127.0.0.1:3855/api/admin/init
```

全新数据库执行一次后的期望值：

| 表 | 期望行数 |
|---|---|
| `permission` | 10 |
| `role` | 3 |
| `rolepermission` | 18 |
| `user` | 2（admin / viewer） |
| `userrole` | 2 |
| `factorcatalog` | 39 |
| `modelartifact` | 2（`v20260815160203` 非 active、`v20261216211930` active） |
| `stockuniverse` | 1000（当前周起始的 Monday） |
| `backtestrun` | 40（8 个有效回测目录 × 5 个策略；历史行沿用其当时的模型版本） |
| `collectionjob` | ≥ 8（8 条因子 Cron + 历史任务） |
| `announcement` | 2818 |
| `regulatoryevent` | 1472 |
| `marketsentimentdaily` | 1 |
| `dailyfactor` | 725,428（82 个交易日 × 12 个因子，含 111,061 行 z-score） |
| `prediction` | 899（需执行一次 predict，见下节） |

页面与接口的权限校验：`viewer` 访问 `/api/admin/init` 返回 `403`，访问 `/admin/init` 会被重定向到 `/dashboard`。

---

## 5.1 重训与预测（因子流水线）

滚动 60 日 z-score 需要每个（股票, 因子）至少 60 个交易日观测，否则训练矩阵为空、重训无法产出模型。
初始化后的快照已包含 82 个交易日的因子历史（72.5 万行），因此**云端无需再回填**即可直接重训。

| 目的 | 命令 | 说明 |
|---|---|---|
| 回填因子历史（仅在缺少历史时才需要） | `python -m factor_pipeline backfill --date 2026-12-15 --window 120` | 写入 9 个 parquet 派生因子 + 重算 z-score；约 25 分钟 / 72.5 万行 |
| 重训模型 | `python -m factor_pipeline retrain --train-end 20261215 --train-start 20261116` | 产出新版本并置 `isActive=1`；也可在「预测管理 → 触发操作」填写训练窗口后点「立即重训模型」 |
| 预测 | `python -m factor_pipeline predict --date 20261215` | 写入 `prediction` 表（本次 899 行：strong 2 / mid 745 / weak 152） |
| 回测 | `python -m factor_pipeline backtest` | 按 5 个策略写入 `backtestrun` |

要点：

- **空结果即失败**：重训若没有产出模型会以非零码退出，任务标记 `failed` 并写明原因（不再"假成功"）。
- **模型版本按时间匹配**：初始化重建历史回测时，会把每条回测归到它当时的模型版本，不会一律改成当前 active 模型。
- **Python 输出为 UTF-8**：服务端 spawn 时注入 `PYTHONIOENCODING=utf-8` / `PYTHONUTF8=1` 并加 `-u`，中文日志与报错在「采集管理」日志里正常显示。
- 预测页默认展示 `prediction` 表里最新交易日的数据（收盘后 cron 17:00 才产出当天结果），页面右上角会标注该交易日。

---

## 6. 运维要点

### 更新种子快照

业务库采集到新数据后，在**有完整数据的那台机器**（本地或云端）执行：

```bash
python scripts/export_seed_snapshots.py
```

输出到 `prisma/seed-snapshots/*.json.gz`（公告 2,818 · 监管 1,472 · 情绪 1 · 因子值 725,428 → 合计 729,719 行，
压缩后约 9.1 MB），提交并同步到目标机后再执行一次初始化即可补齐。

### 定时任务不重复

`ensureFactorCrons()` 以 `(cron, pipelineCmd)` 为键，对 `pending` / `running` 状态的行去重；调度器在任务执行后会写入下一次触发时间的继任行，因此 `collectionjob` 随运行时间增长属正常现象，初始化不会造成重复。

### 回滚

初始化只做插入与更新，不做删除。若需回退单个表，删除对应记录并把 `modelartifact.isActive` 恢复为原值即可；`factorcatalog` / `stockuniverse` 等只读型数据可直接重新执行初始化覆盖。

### 不在初始化范围内的表

`session`、`collectionlog`、`userwatchlist` 属运行态或用户自维护数据；`prediction`、`factoranalysisrun`、`gubapost` 当前 `data/` 下没有对应产物（源库也为空），这四类在页面上标注为「不初始化 / 暂无可 Seed 源」，执行时自动跳过，不视为错误。
