"""Package the deployment bundle into ``Up/``.

The bundle is what gets synced to the cloud server; the server only builds and
runs it (no lint / no type-check / no tests there). Quality verification is a
*local* responsibility, so this script runs the platform quality gate before
anything is written to the bundle — per the project rule "生成部署包" and
"通过验证" must be the same action.

What lands in the bundle
------------------------
The bundle root *is* the app root (the app was flattened out of ``platform/``
into the repo root), so unpacking it on the server gives a ready-to-build
application directory:

    Up/package.json            deps + scripts (package-lock.json alongside)
    Up/server.ts               unified entrypoint (port 3855)
    Up/src/                    Next.js pages & APIs
    Up/prisma/                 schema + migrations + seed snapshots (*.json.gz)
    Up/scripts/                python factor pipeline + report fonts
    Up/docs/                   cloud deployment & data initialization guide
    Up/data/stock_list.csv    stock name table
    Up/data/factor_models/    model artefacts + metrics sidecars
    Up/data/factors/backtest/ backtest detail/trade parquet files
    Up/*.py                    root-level ops scripts (collection / proxy / audit)
    Up/sync-data.sh|.ps1      helpers to push data/daily (1.2 GiB, not bundled)
    Up/README.md              bundle overview + deploy steps
    Up/MANIFEST.txt           file inventory with sizes

Usage
-----
    python scripts/package_up.py                 # validate + package
    python scripts/package_up.py --skip-validate # package only (not allowed on release)
    python scripts/package_up.py --include-daily # also bundle data/daily (huge)
"""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import tempfile
import time
from datetime import datetime
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = REPO_ROOT / "Up"

# 应用根 = 仓库根。打包时把应用根整体复制到部署包根，���下列顶层目录/文件
# 单独处理（Python 脚本、文档、数据资产），其余（src/ prisma/ package.json 等）
# 原样带出。
APP_EXCLUDE_TOP_DIRS = {
    "data",       # 数据资产单独拷贝
    "docs",       # 部署文档单独拷贝
    "scripts",    # Python 脚本单独拷贝
    "Up",         # 部署包自身（必须排除，否则递归拷贝）
    ".git",
    ".localdb",   # 本地 MySQL 实例
    ".venv",      # 本地 Python 虚拟环境（服务器上由 /init 或 npm run setup 重建）
    ".superpowers",
    ".claude",
}
APP_EXCLUDE_TOP_FILES = {
    ".env",       # 密钥不随包分发
    ".env.local",
}
APP_EXCLUDE_ANY_NAMES = {
    "node_modules",
    ".next",
    "__pycache__",
    ".eslintcache",
    "tsconfig.tsbuildinfo",
}
SCRIPTS_IGNORE = ["__pycache__", "*.pyc", "*.baiduyun.*"]
ROOT_PY_IGNORE = ["__pycache__", "*.pyc"]

# 百度网盘同步客户端会在被同步目录里生成/删除瞬时文件
# （`<name>.baiduyun.uploading.cfg`）。仓库根在网盘同步范围内，所以这些文件
# 可能在打包过程中随时出现或消失 —— 清单阶段必须既跳过它们，也容忍中途消失。
TRANSIENT_NAME_MARKERS = (".baiduyun.",)

# Data assets that are small enough to ship inside the bundle.
# stock_list.parquet is REQUIRED: DataService.doInit() creates a DuckDB view
# over it and every data API fails without it (the csv alone is not enough).
BUNDLED_DATA_FILES = [
    Path("data") / "stock_list.csv",
    Path("data") / "stock_list.parquet",
]
BUNDLED_DATA_DIRS = [
    Path("data") / "factor_models",
    Path("data") / "factors" / "backtest",
    # 复权因子（~6 MB）：缺失时 qfq/hfq K线会静默退化为不复权。
    Path("data") / "adjust_factors",
    # 分钟线样本（~1.5 MB）：缺失时分钟图返回空数组。
    Path("data") / "minute_5m",
    Path("data") / "minute_10m",
]

# Data assets that are too large for the bundle; synced separately.
EXTERNAL_DATA_DIRS = [Path("data") / "daily"]


def human_size(num_bytes: float) -> str:
    for unit in ("B", "KB", "MB", "GB"):
        if abs(num_bytes) < 1024 or unit == "GB":
            return f"{num_bytes:.1f} {unit}"
        num_bytes /= 1024
    return f"{num_bytes:.1f} GB"


def run_quality_gate() -> None:
    """Run lint + type-check + unit tests at the app root before packaging."""
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if not npm:
        raise SystemExit("[package_up] 未找到 npm，无法执行质量门禁")
    npx = shutil.which("npx") or shutil.which("npx.cmd")
    if not npx:
        raise SystemExit("[package_up] 未找到 npx，无法执行类型检查")

    steps: list[list[str]] = [
        [npm, "run", "lint"],
        [npx, "tsc", "--noEmit"],
        [npm, "test"],
    ]
    for command in steps:
        print(f"\n[package_up] $ {' '.join(command)}  (cwd=app root)")
        result = subprocess.run(command, cwd=REPO_ROOT, check=False)
        if result.returncode != 0:
            raise SystemExit(
                f"[package_up] 质量门禁失败：{' '.join(command)} "
                f"(exit {result.returncode})，禁止生成部署包"
            )
    print("[package_up] 质量门禁通过（lint + tsc + test）")


def git_commit() -> str:
    try:
        result = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )
    except OSError:
        return "unknown"
    commit = result.stdout.strip()
    return commit or "unknown"


def copy_tree(src: Path, dst: Path, ignore: list[str]) -> None:
    if not src.exists():
        print(f"[package_up] 跳过缺失目录：{src.relative_to(REPO_ROOT)}")
        return
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns(*ignore), dirs_exist_ok=True)


def clear_output(output: Path, attempts: int = 12, delay: float = 4.0) -> None:
    """Remove the previous bundle, retrying around transient Windows locks.

    The repo lives inside a Baidu netdisk sync scope; its indexer holds short
    lived handles on freshly written files, so a single `rmtree` can fail with
    WinError 32 even though nothing is really using the bundle. The indexer can
    hold a freshly copied parquet for 20-60s, hence the generous retry budget.
    """
    last_error: OSError | None = None
    for attempt in range(1, attempts + 1):
        try:
            shutil.rmtree(output)
            return
        except PermissionError as exc:
            last_error = exc
            wait = min(delay * (1 + attempt // 3), 10.0)
            print(
                f"[package_up] 清空旧包被占用（第 {attempt}/{attempts} 次）：{exc.filename}，"
                f"{wait:.0f}s 后重试"
            )
            time.sleep(wait)
    raise SystemExit(
        f"[package_up] 无法清空 {output}：{last_error}\n"
        "请关闭网盘同步/杀毒索引后重试。"
    )


def copy_file(src: Path, dst: Path) -> bool:
    if not src.exists():
        print(f"[package_up] 跳过缺失文件：{src.relative_to(REPO_ROOT)}")
        return False
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    return True


def is_transient(path: Path) -> bool:
    return any(marker in path.name for marker in TRANSIENT_NAME_MARKERS)


def collect_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file() and not is_transient(p))


def total_size(paths: list[Path]) -> int:
    """Sum sizes, tolerating files the netdisk client deletes mid-scan."""
    total = 0
    for path in paths:
        try:
            total += path.stat().st_size
        except FileNotFoundError:
            continue
    return total


def purge_transient(root: Path) -> None:
    """Delete netdisk transient files that landed inside the bundle."""
    for path in root.rglob("*"):
        if path.is_file() and is_transient(path):
            try:
                path.unlink()
            except OSError:
                pass


def copy_app_root(src: Path, dst: Path) -> None:
    """Copy the application root into the bundle root.

    The app root *is* the repo root after flattening (``package.json`` /
    ``src/`` / ``prisma/`` / ``scripts/`` / ``data/`` all live on one level),
    so the bundle root is the app root too.

    Exclusion rules are path-aware on purpose: ``src/app/(dashboard)/data/``
    is a Next.js route folder named ``data`` and must not be dropped by a
    basename rule.
    """
    src = src.resolve()

    def _ignore(directory: str, names: list[str]) -> set[str]:
        rel_dir = Path(directory).relative_to(src).as_posix()
        if rel_dir == ".":
            rel_dir = ""
        ignored: set[str] = set()
        for name in names:
            if rel_dir == "":
                if name in APP_EXCLUDE_TOP_DIRS or name in APP_EXCLUDE_TOP_FILES:
                    ignored.add(name)
                    continue
                if name.endswith(".py") or name.endswith(".pyc"):
                    ignored.add(name)
                    continue
                if name.startswith("cookies-") and name.endswith(".txt"):
                    ignored.add(name)
                    continue
            if name in APP_EXCLUDE_ANY_NAMES or name.startswith(".next-"):
                ignored.add(name)
            elif name.endswith(".pyc"):
                ignored.add(name)
            elif ".baiduyun." in name:
                # 百度网盘同步客户端的瞬时临时文件（*.baiduyun.uploading.cfg）
                ignored.add(name)
        return ignored

    shutil.copytree(src, dst, ignore=_ignore, dirs_exist_ok=True)


def write_readme(output: Path, commit: str, file_count: int, size_bytes: int) -> None:
    daily_rel = "data/daily"
    readme = f"""# 云端部署包（Up/）

由 `python scripts/package_up.py` 生成，用于同步到云服务器。
生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}　代码版本：`{commit}`
包内文件：{file_count} 个，合计 {human_size(size_bytes)}

## 1. 包内容

部署包根目录 **就是应用根目录**（`package.json` 在这里），整体铺开后可直接
`cd /opt/stock && npm ci`：

```
Up/
├── package.json              依赖与脚本（package-lock.json 一同带出）
├── server.ts                 统一入口（3855：页面 + API + /realtime/ws + /healthz）
├── src/                      Next.js 页面与 API（含 /admin/init 数据初始化）
├── prisma/                   schema + migrations + seed 快照（*.json.gz）
├── scripts/                  Python 因子流水线与报告字体（NotoSansSC-Regular.ttf）
├── docs/                     cloud-deploy-and-data-init.md（部署与初始化指南）
├── data/                     已随包携带的数据资产
│   ├── stock_list.csv/.parquet  股票名称表（parquet 为数据接口硬依赖）
│   ├── factor_models/        模型产物与 metrics sidecar
│   ├── factors/backtest/     回测明细与成交 parquet
│   ├── adjust_factors/       复权因子（qfq/hfq K线依赖）
│   └── minute_5m/ minute_10m/ 分钟线样本
├── *.py                      根级运维脚本（采集 / 代理 / 巡检）
├── sync-data.sh / .ps1       单独同步 data/daily（1.2 GiB）的脚本
├── README.md                 本文件
└── MANIFEST.txt              文件清单与体积
```

不含 `node_modules/`、`.next/`、`.env`（本地密钥与构建产物不进包）。

## 2. 服务器前置条件

| 项 | 要求 | 说明 |
|---|---|---|
| Node.js | ≥ 18（推荐 20/22 LTS） | `npm ci` / `npx next build` / `npm start` 均需要 |
| MySQL | 8.x | 库必须已创建；21 张业务表由 `npx prisma migrate deploy` 建立 |
| Python | 3.10+ | **运行时必需**：行情守护进程、因子流水线（backfill/retrain/predict/backtest）、报告生成、因子分析接口均以子进程调用 Python |
| Python 依赖 | `scripts/requirements.txt` | `pip install -r scripts/requirements.txt` |
| 端口 | 3855 | 页面 + API + `/realtime/ws` + `/healthz` 共用同一端口；需在安全组/防火墙放行 |
| 磁盘 | ≥ 10 GB | 包 36 MB + `data/daily` 1.2 GiB + `node_modules` 约 0.5 GB + `.next` 约 0.2 GB + MySQL 数据 |
| 内存 | ≥ 4 GB（8 GB 更稳） | DuckDB 扫描 parquet 与 LightGBM 训练是内存大户 |
| 出网 | 需能访问 akshare / baostock / 行情源 | 必要时在「管理配置 → 网络代理」配置，或设 `STOCK_PROXY_URL` |
| 进程守护 | systemd / pm2 | `npm start` 退出即服务中断 |

> **坑 1：`npm ci` 时不要带 `NODE_ENV=production`。** npm 在该环境变量下会自动
> `--omit=dev`，导致 `tsx` / `typescript` / `prisma` CLI 装不上 —— `npm start`
> 立即崩溃、`next build` 的类型检查也无法完成。只在**运行**阶段设 `NODE_ENV=production`。

### 服务器目录布局（硬约束）

应用根 == 仓库根，`data/`、`scripts/` 必须与应用根**平级**：

```
/opt/stock/            ← 应用根（package.json 在这一层）
├── src/  prisma/  server.ts  package.json
├── scripts/          ← PYTHONPATH 指向这里
├── data/             ← Up/data + 同步过来的 data/daily
└── docs/
```

`data/` 或 `scripts/` 缺失会让股票池 / 模型 / 回测步骤显示「无源」并跳过，
Python 子进程也会静默失效。

## 3. 部署步骤（服务器只构建与运行，不做校验）

```bash
cd /opt/stock
npm ci                      # 依赖未变，已装过可跳过；切勿带 NODE_ENV=production
npx prisma generate         # 生成 Prisma Client
npx prisma migrate deploy   # 全新库必须执行；已有库 schema 未变可跳过
npm run seed:if-empty       # 空库创建默认账号 admin/admin、viewer/viewer；已有账号跳过
npm run build               # 只做 next build（服务器不跑 lint/tsc/test）
npm run start:prod           # 生产启动，端口显式固定 3855（等价于 npm start）
```

> **首登**：全新库 `migrate deploy` 只建表不建账号，而 `/admin/init` 需要登录后
> 才能访问 —— 必须先跑 `npm run seed:if-empty`（或 `npx prisma db seed`），
> 用 admin/admin 登录后立即在「个人中心」改密。

> **质量门禁只在本地跑**：`npm run build` 不再挂 `prebuild`，服务器端只构建与
> 运行；lint + tsc + test 由 `python scripts/package_up.py` 在生成部署包之前
> 强制执行（任一失败即禁止打包）。

## 4. 同步 {daily_rel}（体积大，未随包携带）

```bash
# Linux / macOS（rsync）—— 第一个参数是「远端仓库根」，不是 data 目录
bash sync-data.sh user@cloud-host /opt/stock

# Windows（PowerShell，scp）—— 同上
powershell -ExecutionPolicy Bypass -File sync-data.ps1 user@cloud-host C:\\opt\\stock
```

> 脚本内部会把 `data/daily` 拼在参数之后（`$REMOTE/data/daily`），所以参数必须传
> **仓库根**（即包含 `package.json` 与 `data/` 的那一层）。传成 `/opt/stock/data`
> 会得到 `/opt/stock/data/data/daily`，初始化页会提示「无源」。

`{daily_rel}` 是日线 parquet（股票池 Top 1000 的唯一来源）。
未同步时，初始化页面会把「股票池」步骤标记为「无源」并跳过，其余步骤不受影响。

## 5. 执行数据初始化

1. 浏览器访问 `http://<云端IP>:3855/`，用 admin 登录；
2. 进入 **管理配置 → 数据初始化**（`/admin/init`）；
3. 检查「数据库表状态」与「初始化步骤」，点击 **开始初始化** → 确认；
4. 执行约 30 秒（股票池扫描日线 parquet 约 20–25 秒）；
5. 「最近一次执行」表可查看每步的新增 / 更新 / 跳过 / 耗时；重复执行为幂等操作。

详细步骤、校验命令与期望行数见 `docs/cloud-deploy-and-data-init.md`。

## 6. 注意事项

- `.env` 未随包携带，无需手工创建：向导会在应用根生成（至少包含 `DATABASE_URL`；
  `SESSION_SECRET` 建议自行补一个随机值）；
- 首次环境准备二选一：
  - **页面（推荐）**：启动服务后打开 `http://<云端IP>:3855/init`（无需登录、无需口令），
    分页向导按四步走完 —— 数据库连接（写 `.env` + 建表）→ Python 环境（`.venv` + 依赖 + `PYTHON_BIN`）
    → 管理员账号 → 数据播种 → 完成，每页只填当前步骤、完成一步自动翻页、刷新停在当前待完成步骤，
    最后点「完成初始化」，**全程不需要重启服务**；
    未完成初始化时全站请求自动熔断到该页面，完成后 `/init` 自动封禁；
    ⚠️ 初始化完成前该页面不限制访问来源，请在受控网络内操作；
  - **命令行**：在应用根执行 `npm run setup`（`--check` 只做自检，`--skip-migrate` 不动数据库）。
- 解包 / rsync **只覆盖、不删除**：上一版里被改名或删除的文件会残留在应用根目录，
  被 `next build` 当成有效路由一起编译而报错（并白烧 CPU）。解包后请执行一次：
  `bash scripts/prune_stale.sh`（`--check` 只列出不删除）；`scripts/deploy_up.sh` 已自动做这一步；
- 服务器构建建议限流（质量门禁已在本地打包前跑完，可跳过内置检查）：
  `NEXT_BUILD_CPUS=2 NEXT_BUILD_SKIP_CHECKS=1 NODE_OPTIONS=--max-old-space-size=4096 npx next build`；
- 实时行情（守护进程 + Python 桥接）在环境就绪前**不会启动也不会连接**；
  向导第 2 步写完 `PYTHON_BIN` 后会自动重新评估并拉起，无需重启
  （`REALTIME_AUTOSTART=0` 可彻底关闭自动启动）；
- 初始化不会覆盖已有账号密码与已有业务数据；
- `session` / `collectionlog` / `userwatchlist` 属运行态数据，`prediction` /
  `factoranalysisrun` / `gubaPost` 当前无种子源，这 6 类不会初始化；
- 预测页在首次 `predict` 前为空属正常：初始化后可在「预测管理 → 触发操作」
  手动执行一次 predict，或等收盘后 17:00 的 Cron 自动产出；
- 一键部署（rsync + 远端构建/迁移/播种/启动）见 `scripts/deploy_up.sh`。
"""
    (output / "README.md").write_text(readme, encoding="utf-8")


def write_sync_scripts(output: Path) -> None:
    sh = """#!/usr/bin/env bash
# Push the daily parquet store (not bundled in Up/) to the cloud host.
#
# Usage: bash sync-data.sh <user@host> <remote-repo-root>
#
# <remote-repo-root> is the directory on the remote host that will contain
# package.json and data/ (e.g. /opt/stock) -- NOT the data directory itself.
# The script appends "data/daily" to it, so passing /opt/stock/data would
# create /opt/stock/data/data/daily and the init page would report "no source".
set -euo pipefail

REMOTE="${1:?usage: sync-data.sh <user@host> <remote-repo-root>}"
LOCAL_ROOT="$(cd "$(dirname "$0")" && pwd)"
SOURCE="${LOCAL_ROOT}/../data/daily"

if [ ! -d "$SOURCE" ]; then
  echo "source directory not found: $SOURCE" >&2
  exit 1
fi

echo "syncing $SOURCE -> $REMOTE/data/daily"
mkdir -p "$REMOTE/data"
rsync -av --info=progress2 --partial "$SOURCE/" "$REMOTE/data/daily/"
echo "done"
"""
    ps1 = """<#
.SYNOPSIS
    Push the daily parquet store (not bundled in Up/) to the cloud host.
.DESCRIPTION
    <RemoteRepoRoot> is the directory on the remote host that will contain
    package.json and data/ (e.g. C:\\opt\\stock) -- NOT the data directory itself.
    The script appends "data\\daily" to it, so passing C:\\opt\\stock\\data
    would create C:\\opt\\stock\\data\\data\\daily and the init page would
    report "no source".
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File sync-data.ps1 user@cloud-host C:\\opt\\stock
#>
param(
    [Parameter(Mandatory = $true)][string]$Remote,
    [Parameter(Mandatory = $true)][string]$RemoteRepoRoot
)

$ErrorActionPreference = "Stop"
$bundleRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$source = Join-Path (Split-Path -Parent $bundleRoot) "data\\daily"

if (-not (Test-Path $source)) {
    throw "source directory not found: $source"
}

$target = "$RemoteRepoRoot/data/daily"
Write-Host "syncing $source -> $target"
scp -r "$source\*" "${Remote}:$target"
Write-Host "done"
"""
    (output / "sync-data.sh").write_text(sh, encoding="utf-8")
    (output / "sync-data.ps1").write_text(ps1, encoding="utf-8")


def write_manifest(output: Path, commit: str) -> None:
    lines = [
        "A 股数据平台 · 云端部署包清单",
        f"generated_at: {datetime.now().isoformat(timespec='seconds')}",
        f"git_commit: {commit}",
        "",
        f"{'size_bytes':>12}  path",
        "-" * 72,
    ]
    total = 0
    for path in collect_files(output):
        if path.name == "MANIFEST.txt":
            continue
        try:
            size = path.stat().st_size
        except FileNotFoundError:
            # 网盘客户端在扫描期间删除了瞬时文件 —— 忽略即可。
            continue
        total += size
        lines.append(f"{size:>12}  {path.relative_to(output).as_posix()}")
    lines.append("-" * 72)
    lines.append(f"{total:>12}  TOTAL")
    lines.append("")
    lines.append("未包含：data/daily（1.2 GiB，使用 sync-data.sh / sync-data.ps1 单独同步）")
    (output / "MANIFEST.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")


def preserve_user_archives(output: Path) -> list[tuple[Path, Path]]:
    """Move user-made archives out of the bundle before it is wiped.

    `Up/` is cleared wholesale on every run, which silently destroyed a
    hand-made `Up.rar` once. Anything the user dropped in there is parked in a
    temp dir and restored after packaging.
    """
    if not output.exists():
        return []
    parked: list[tuple[Path, Path]] = []
    for path in sorted(output.glob("*.rar")) + sorted(output.glob("*.zip")):
        if not path.is_file():
            continue
        target = Path(tempfile.mkdtemp(prefix="package_up_keep_")) / path.name
        try:
            shutil.move(str(path), str(target))
            parked.append((target, path))
            print(f"[package_up] 暂存用户压缩包：{path.name}")
        except OSError as exc:
            print(f"[package_up] 无法暂存 {path.name}：{exc}")
    return parked


def restore_user_archives(parked: list[tuple[Path, Path]]) -> None:
    for source, destination in parked:
        try:
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(destination))
            print(f"[package_up] 已还原用户压缩包：{destination.name}")
        except OSError as exc:
            print(f"[package_up] 还原失败 {destination.name}：{exc}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Package the Up/ deployment bundle")
    parser.add_argument(
        "--output",
        default=str(DEFAULT_OUTPUT),
        help="bundle output directory (default: <repo>/Up)",
    )
    parser.add_argument(
        "--skip-validate",
        action="store_true",
        help="skip the local quality gate (development only)",
    )
    parser.add_argument(
        "--include-daily",
        action="store_true",
        help="also copy data/daily into the bundle (adds ~1.2 GiB)",
    )
    args = parser.parse_args()

    output = Path(args.output).resolve()

    if not args.skip_validate:
        run_quality_gate()
    else:
        print("[package_up] 已跳过质量门禁（--skip-validate），仅用于本地调试")

    if output.exists():
        print(f"[package_up] 清空旧包 {output}")
        parked = preserve_user_archives(output)
        clear_output(output)
    else:
        parked = []
    output.mkdir(parents=True, exist_ok=True)

    copy_app_root(REPO_ROOT, output)
    copy_tree(REPO_ROOT / "scripts", output / "scripts", SCRIPTS_IGNORE)
    for root_py in sorted(REPO_ROOT.glob("*.py")):
        if any(root_py.match(pattern) for pattern in ROOT_PY_IGNORE):
            continue
        copy_file(root_py, output / root_py.name)

    copy_file(
        REPO_ROOT / "docs" / "deployment" / "cloud-deploy-and-data-init.md",
        output / "docs" / "cloud-deploy-and-data-init.md",
    )

    for relative in BUNDLED_DATA_FILES:
        copy_file(REPO_ROOT / relative, output / relative)
    for relative in BUNDLED_DATA_DIRS:
        copy_tree(REPO_ROOT / relative, output / relative, ["__pycache__", "*.pyc", "*.baiduyun.*"])

    if args.include_daily:
        for relative in EXTERNAL_DATA_DIRS:
            copy_tree(REPO_ROOT / relative, output / relative, ["__pycache__", "*.pyc", "*.baiduyun.*"])
    else:
        for relative in EXTERNAL_DATA_DIRS:
            placeholder = output / relative / "README.md"
            placeholder.parent.mkdir(parents=True, exist_ok=True)
            placeholder.write_text(
                "# 该目录未随部署包携带\n\n"
                "日线 parquet 体积约 1.2 GiB，请使用部署包根目录下的\n"
                "`sync-data.sh` / `sync-data.ps1` 单独同步到服务器。\n\n"
                "未同步时，初始化页面的「股票池（Top 1000）」步骤会被标记为\n"
                "「无源」并跳过，其余步骤不受影响。\n",
                encoding="utf-8",
            )

    write_sync_scripts(output)

    purge_transient(output)
    commit = git_commit()
    files = collect_files(output)
    total = total_size(files)
    write_readme(output, commit, len(files), total)
    write_manifest(output, commit)

    files = collect_files(output)
    total = total_size(files)
    print(
        f"\n[package_up] 部署包已生成：{output} "
        f"（{len(files)} 个文件，{human_size(total)}，commit {commit}）"
    )
    # 放在最后：用户压缩包不属于包内容，不进 MANIFEST / 文件数统计。
    restore_user_archives(parked)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
