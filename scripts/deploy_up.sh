#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 一键部署 Up/ 部署包到云服务器：rsync 同步 → 远端安装/构建/迁移 → 重启 → 健康检查
#
# 用法：
#   bash scripts/deploy_up.sh <user@host> <remote-repo-root> [选项]
#
#   <remote-repo-root>  远端应用根目录（包含 package.json 与 data/ 的那一层），
#                        例如 /opt/stock。部署包根目录即应用根，解包后可直接
#                        `cd /opt/stock && npm ci`。
#                        注意脚本内部会自己拼 data/daily，所以不要传
#                        /opt/stock/data。
#
# 选项：
#   --bundle <dir>      部署包目录，默认 <仓库>/Up
#   --port <n>          服务端口，默认 3855（用于健康检查）
#   --service <name>    systemd 服务名，默认 stock-platform
#   --skip-daily        不同步 data/daily（1.2 GiB）
#   --skip-build        跳过 npm ci / prisma generate / next build
#   --no-restart        不同步后重启服务
#   --dry-run           只打印将要执行的命令
#
# 依赖：本地与远端都要有 rsync / ssh；远端要有 node、npm、python、curl。
#
# 示例：
#   bash scripts/deploy_up.sh root@1.2.3.4 /opt/stock
#   bash scripts/deploy_up.sh root@1.2.3.4 /opt/stock --skip-daily
# ---------------------------------------------------------------------------
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PARENT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
if [ "$(basename "$PARENT_DIR")" = "Up" ]; then
  DEFAULT_BUNDLE="$PARENT_DIR"
else
  DEFAULT_BUNDLE="$PARENT_DIR/Up"
fi

BUNDLE="$DEFAULT_BUNDLE"
REMOTE=""
REMOTE_ROOT=""
PORT="3855"
SERVICE="stock-platform"
SKIP_DAILY=0
SKIP_BUILD=0
DO_RESTART=1
DRY_RUN=0

log()  { printf '[deploy_up] %s\n' "$*"; }
fail() { printf '[deploy_up] 错误：%s\n' "$*" >&2; exit 1; }

usage() {
  sed -n '2,30p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
}

# ---------------------------------------------------------------------------
# 参数解析
# ---------------------------------------------------------------------------
while [ $# -gt 0 ]; do
  case "$1" in
    --bundle)      BUNDLE="${2:?--bundle 需要一个目录}"; shift 2 ;;
    --port)        PORT="${2:?--port 需要一个端口号}"; shift 2 ;;
    --service)     SERVICE="${2:?--service 需要一个服务名}"; shift 2 ;;
    --skip-daily)  SKIP_DAILY=1; shift ;;
    --skip-build)  SKIP_BUILD=1; shift ;;
    --no-restart)  DO_RESTART=0; shift ;;
    --dry-run)     DRY_RUN=1; shift ;;
    -h|--help)     usage ;;
    -*)            fail "未知选项：$1（用 --help 查看用法）" ;;
    *)             if [ -z "$REMOTE" ]; then REMOTE="$1"; elif [ -z "$REMOTE_ROOT" ]; then REMOTE_ROOT="$1"; else fail "参数过多：$1"; fi; shift ;;
  esac
done

[ -n "$REMOTE" ] || usage
[ -n "$REMOTE_ROOT" ] || usage

# ---------------------------------------------------------------------------
# 前置检查
# ---------------------------------------------------------------------------
[ -d "$BUNDLE" ] || fail "部署包目录不存在：$BUNDLE（先运行 python scripts/package_up.py 生成）"
[ -f "$BUNDLE/MANIFEST.txt" ] || fail "部署包缺少 MANIFEST.txt：$BUNDLE 不是有效的部署包"
[ -d "$BUNDLE/src" ] || fail "部署包缺少 src/：$BUNDLE"
[ -d "$BUNDLE/scripts" ] || fail "部署包缺少 scripts/：$BUNDLE"
[ -f "$BUNDLE/package.json" ] || fail "部署包缺少 package.json：$BUNDLE"

case "$REMOTE_ROOT" in
  */data|*/data/) fail "远端根目录不能以 /data 结尾（脚本会自动拼 data/daily）：$REMOTE_ROOT" ;;
esac

command -v ssh >/dev/null 2>&1 || fail "本机缺少 ssh"
command -v rsync >/dev/null 2>&1 || fail "本机缺少 rsync"

log "部署包：$BUNDLE"
log "目标　：${REMOTE}:${REMOTE_ROOT}  端口 ${PORT}  服务 ${SERVICE}"

# ---------------------------------------------------------------------------
# 1) 同步部署包（不含 node_modules / .next / .env / data/daily）
#    --delete 只清理未排除的路径；下列排除项在远端受保护，不会被删除。
# ---------------------------------------------------------------------------
RSYNC_EXCLUDES=(
  --exclude '/data/daily/'
  --exclude '/node_modules/'
  --exclude '/.next/'
  --exclude '/.next-*/'
  --exclude '/.env'
  --exclude '/.env.local'
  --exclude '/.venv/'
  --exclude '/.eslintcache'
  --exclude '/tsconfig.tsbuildinfo'
  --exclude '/cookies-*.txt'
  --exclude '__pycache__/'
  --exclude '*.pyc'
)

RSYNC_CMD=(rsync -az --delete --info=progress2 "${RSYNC_EXCLUDES[@]}" "$BUNDLE/" "${REMOTE}:${REMOTE_ROOT}/")
log "同步部署包 → ${REMOTE}:${REMOTE_ROOT}/"
if [ "$DRY_RUN" = "1" ]; then
  printf '  %s\n' "${RSYNC_CMD[*]}"
else
  "${RSYNC_CMD[@]}"
fi

# ---------------------------------------------------------------------------
# 2) 同步 data/daily（体积大，单独一步，可断点续传）
# ---------------------------------------------------------------------------
DAILY_SRC="$(cd "$BUNDLE/.." && pwd)/data/daily"
if [ "$SKIP_DAILY" = "0" ]; then
  if [ ! -d "$DAILY_SRC" ]; then
    log "跳过 data/daily：本地不存在 $DAILY_SRC"
  else
    DAILY_RSYNC=(rsync -az --info=progress2 --partial "$DAILY_SRC/" "${REMOTE}:${REMOTE_ROOT}/data/daily/")
    log "同步 data/daily → ${REMOTE}:${REMOTE_ROOT}/data/daily/（约 1.2 GiB）"
    if [ "$DRY_RUN" = "1" ]; then
      printf '  %s\n' "${DAILY_RSYNC[*]}"
    else
      "${DAILY_RSYNC[@]}"
    fi
  fi
else
  log "按要求跳过 data/daily（初始化时「股票池」步骤会标记为「无源」）"
fi

# ---------------------------------------------------------------------------
# 3) 远端：安装依赖 → 生成 Prisma Client → 迁移 → 构建 → 重启 → 健康检查
# ---------------------------------------------------------------------------
REMOTE_ARGS="$(printf '%q ' "$REMOTE_ROOT" "$PORT" "$SERVICE" "$SKIP_BUILD" "$DO_RESTART")"

if [ "$DRY_RUN" = "1" ]; then
  log "远端构建/迁移/重启命令（dry-run，未执行）"
  exit 0
fi

log "远端执行：npm ci → prisma generate → prisma migrate deploy → next build → 重启"
ssh "$REMOTE" "bash -s -- $REMOTE_ARGS" <<'REMOTE_SCRIPT'
set -euo pipefail

ROOT="$1"
PORT="$2"
SERVICE="$3"
SKIP_BUILD="$4"
DO_RESTART="$5"

cd "$ROOT"

# ---------------------------------------------------------------------------
# 清理上一版残留的源码文件。
#
# 解包 / rsync 只覆盖、不删除：旧版本里被改名或删除的文件（例如
# src/app/setup/SetupWizard.tsx）会留在服务器上，被 next build 当成有效路由一起
# 编译 —— 旧文件引用已改名的字段就会报类型错误，同时白白吃掉 CPU 与内存。
#
# 依据部署包里的 MANIFEST.txt 做差集：只在源码目录（src / scripts / prisma /
# public）内清理，绝不碰 .env、.venv、node_modules、.next、data 等运行期数据。
# ---------------------------------------------------------------------------
prune_stale_sources() {
  if [ ! -f MANIFEST.txt ]; then
    echo "[remote] 未找到 MANIFEST.txt，跳过残留文件清理"
    return 0
  fi

  manifest_list="$(mktemp)"
  present_list="$(mktemp)"
  stale_list="$(mktemp)"

  # MANIFEST 由 Windows 生成，是 CRLF；先去掉 \r 再取第 2 列（路径）。
  tr -d '\r' < MANIFEST.txt |
    awk 'NF >= 2 && $2 ~ /^(src|scripts|prisma|public)\// { print $2 }' |
    sort -u > "$manifest_list"

  { find src scripts prisma public -type f 2>/dev/null || true; } |
    sed 's|^\./||' | sort -u > "$present_list"

  comm -23 "$present_list" "$manifest_list" > "$stale_list"

  if [ -s "$stale_list" ]; then
    echo "[remote] 清理上一版残留文件："
    while IFS= read -r stale; do
      echo "  - ${stale}"
      rm -f -- "$stale"
    done < "$stale_list"
    find src scripts prisma public -type d -empty -delete 2>/dev/null || true
  else
    echo "[remote] 无残留文件需要清理"
  fi

  rm -f "$manifest_list" "$present_list" "$stale_list"
}
prune_stale_sources

# 旧构建产物会与新代码混杂，构建前清掉（只删 .next，不影响运行期数据）。
if [ "$SKIP_BUILD" != "1" ]; then
  rm -rf .next
fi

# 首次部署没有 .env 是**允许**的：此时跳过数据库迁移与播种，照常构建并启动，
# 服务会以「未初始化」状态运行：全站请求熔断到免登录向导 /init，由向导或
# `npm run setup` 补齐 DATABASE_URL / .venv / Python 依赖后再重启。
NO_DB=0
if [ ! -f .env ] || ! grep -q '^[[:space:]]*DATABASE_URL=' .env; then
  NO_DB=1
  echo "[remote] 未检测到 .env 中的 DATABASE_URL —— 跳过 migrate / seed（首次部署）"
  echo "[remote] 服务将以未初始化状态启动（其余路径熔断到 /init），请打开 http://<主机>:${PORT}/init 完成初始化"
fi

if [ "$SKIP_BUILD" != "1" ]; then
  # npm 在 NODE_ENV=production 下会自动 --omit=dev，导致 tsx / typescript /
  # prisma CLI 缺失，npm start 与 next build 都会失败。安装阶段必须清掉它。
  unset NODE_ENV
  echo "[remote] npm ci"
  npm ci
  echo "[remote] prisma generate"
  npx prisma generate

  # 收敛构建并发，避免小规格云主机被 next build 打满 CPU / 内存。
  # 质量门禁（lint + tsc + test）已在本地打包前跑完，服务器只构建与运行，
  # 因此默认跳过构建内置的 ESLint 与类型检查（可用环境变量覆盖）。
  export NEXT_BUILD_CPUS="${NEXT_BUILD_CPUS:-2}"
  export NEXT_BUILD_SKIP_CHECKS="${NEXT_BUILD_SKIP_CHECKS:-1}"
  export NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=4096}"

  # 再叠一层硬性 CPU 限制：nice 降低优先级（不抢线上服务），
  # NEXT_BUILD_TASKSET=0,1 可把构建钉在指定核上（taskset 不存在时自动忽略）。
  build_cmd=(npx next build)
  if [ -n "${NEXT_BUILD_TASKSET:-}" ] && command -v taskset >/dev/null 2>&1; then
    build_cmd=(taskset -c "${NEXT_BUILD_TASKSET}" "${build_cmd[@]}")
  fi
  if command -v nice >/dev/null 2>&1; then
    build_cmd=(nice -n "${NEXT_BUILD_NICE:-10}" "${build_cmd[@]}")
  fi

  echo "[remote] next build (cpus=${NEXT_BUILD_CPUS}, skipChecks=${NEXT_BUILD_SKIP_CHECKS}, taskset=${NEXT_BUILD_TASKSET:-none}, nice=${NEXT_BUILD_NICE:-10})"
  "${build_cmd[@]}"
fi

if [ "$NO_DB" = "0" ]; then
  echo "[remote] prisma migrate deploy"
  # 库连不上（库不存在 / 账号密码错 / 3306 未放行）时**不要中断整个部署**：
  # 服务照常启动并熔断到 /init，由向导第 1 步修正连接串后重新建表。
  if ! npx prisma migrate deploy; then
    echo "[remote] ⚠️ 数据库迁移失败（可能是库不存在 / 账号密码错 / 3306 未放行）" >&2
    echo "[remote]    服务仍会启动；打开 http://<主机>:${PORT}/init 在第 1 步修正连接串并建表" >&2
  fi

  # 默认**不再**自动创建 admin/admin、viewer/viewer：这两个账号口令公开，而且一旦
  # 建出来站点就会被判定为「已初始化」，/init 向导随即封禁、无法使用。
  # 空库请走 /init 向导第 3 步创建自己的管理员；确实需要默认账号时显式设置
  # SEED_DEFAULT_ACCOUNTS=1（仅在受控网络内、且初始化完成后请立即改密）。
  if [ "${SEED_DEFAULT_ACCOUNTS:-0}" = "1" ]; then
    echo "[remote] seed:if-empty（SEED_DEFAULT_ACCOUNTS=1，创建 admin/admin、viewer/viewer）"
    if ! npm run seed:if-empty; then
      echo "[remote] ⚠️ seed:if-empty 失败，跳过（可在 /init 向导第 3 步创建管理员）" >&2
    fi
  else
    echo "[remote] 跳过默认账号播种（空库由 /init 向导第 3 步创建管理员）"
  fi
fi

if [ "$DO_RESTART" = "1" ]; then
  echo "[remote] 重启服务 ${SERVICE}"
  if command -v systemctl >/dev/null 2>&1 &&
     systemctl list-unit-files 2>/dev/null | grep -q "^${SERVICE}\.service$"; then
    systemctl restart "${SERVICE}.service"
  else
    echo "[remote] 未找到 systemd 单元 ${SERVICE}.service，改为 nohup 后台启动"
    pkill -f "tsx server.ts" 2>/dev/null || true
    sleep 1
    nohup npm run start:prod >"/tmp/${SERVICE}.log" 2>&1 &
  fi
else
  echo "[remote] 按要求跳过重启"
fi

echo "[remote] 健康检查 http://127.0.0.1:${PORT}/healthz"
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  if curl -fsS "http://127.0.0.1:${PORT}/healthz"; then
    echo
    echo "[remote] 部署完成"
    exit 0
  fi
  sleep 3
done

echo "[remote] 健康检查失败（30s 内无响应）" >&2
echo "[remote] 排查：systemctl status ${SERVICE}.service / tail -n 100 /tmp/${SERVICE}.log" >&2
exit 1
REMOTE_SCRIPT

log "全部完成。浏览器访问 http://<云端IP>:${PORT}/init 完成初始化（数据库连接 → Python 环境 → 管理员账号 → 数据播种）；已初始化的站点直接访问 / 登录。"
