#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# 清理服务器上「上一版残留」的源码文件。
#
# 为什么需要它：tar 解包 / rsync **只覆盖、不删除**。旧版本里被改名或删除的文件
# （例如 src/app/setup/SetupWizard.tsx）会留在应用根目录，被 next build 当成有效
# 路由一起编译 —— 旧文件引用已改名的字段就会报类型错误，同时白白吃掉 CPU 与内存：
#
#   ./src/app/setup/SetupWizard.tsx:102:37
#   Type error: Property 'setup' does not exist on type 'EnvStatusResponse ...'
#
# 用法（在应用根目录执行）：
#   bash scripts/prune_stale.sh            # 列出并删除残留文件
#   bash scripts/prune_stale.sh --check    # 只列出，不删除（退出码 1 表示有残留）
#
# 依据包内 MANIFEST.txt 做差集，只处理 src / scripts / prisma / public 四个源码目录，
# 绝不触碰 .env、.venv、node_modules、.next、data 等运行期数据。
# ---------------------------------------------------------------------------
set -euo pipefail

APP_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_ROOT"

CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    -h|--help) sed -n '2,22p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "[prune] 未知参数：$arg（只支持 --check）" >&2; exit 2 ;;
  esac
done

if [ ! -f MANIFEST.txt ]; then
  echo "[prune] 未找到 MANIFEST.txt —— 这不是完整的部署包目录，已跳过。"
  echo "[prune] 若是手工解包，请直接删除旧目录：rm -rf src/app/setup src/app/api/setup src/lib/setup-guard.ts"
  exit 0
fi

SCAN_DIRS=(src scripts prisma public)

manifest_list="$(mktemp)"
present_list="$(mktemp)"
stale_list="$(mktemp)"
trap 'rm -f "$manifest_list" "$present_list" "$stale_list"' EXIT

# MANIFEST 由 Windows 生成，是 CRLF；先去掉 \r，再取第 2 列（路径）。
tr -d '\r' < MANIFEST.txt |
  awk 'NF >= 2 && $2 ~ /^(src|scripts|prisma|public)\// { print $2 }' |
  sort -u > "$manifest_list"

{ find "${SCAN_DIRS[@]}" -type f 2>/dev/null || true; } |
  sed 's|^\./||' | sort -u > "$present_list"

# 只在两边都排好序时 comm 才有意义；两边都用同一个 sort -u，一致。
comm -23 "$present_list" "$manifest_list" > "$stale_list"

if [ ! -s "$stale_list" ]; then
  echo "[prune] 检查通过：src / scripts / prisma / public 下没有上一版残留文件。"
  exit 0
fi

echo "[prune] 发现上一版残留文件（共 $(wc -l < "$stale_list") 个）："
while IFS= read -r stale; do
  echo "  - ${stale}"
done < "$stale_list"

if [ "$CHECK_ONLY" = "1" ]; then
  echo "[prune] --check 模式：未删除任何文件。去掉 --check 重新执行即可清理。"
  exit 1
fi

while IFS= read -r stale; do
  rm -f -- "$stale"
done < "$stale_list"

# 清理后留下的空目录一并删掉（只在这四个源码目录内）。
find "${SCAN_DIRS[@]}" -type d -empty -delete 2>/dev/null || true

echo "[prune] 已清理。旧构建产物请一并删除后重新构建：rm -rf .next"
