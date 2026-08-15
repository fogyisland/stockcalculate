#!/usr/bin/env bash
# Phase 11 T10 end-to-end orchestrator.
#
# Sequence (set -e — any failure aborts):
#   1. npx tsc --noEmit (in platform/)           — type check
#   2. npm run build    (in platform/)           — production build
#   3. python scripts/factor_pipeline/e2e.py     — 12-item acceptance
#   4. bash scripts/e2e-phase10b.sh              — backward compatibility
#
# Stdout from every phase is echoed back so the controller can see
# what passed / failed. Timing is captured per phase for the report.
#
# Requires: dev server may or may not be running. Phase 10b's own
# pre-clean tolerates an absent server; we do not start it here.
#
# Exit code: propagates the FIRST failing phase. Phase 10b E2E itself
# exits non-zero if any of its 8 sub-steps fail.

set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

phase() {
  local label="$1"; shift
  local start
  start=$(date +%s)
  echo
  echo "============================================================"
  echo "[Phase] $label"
  echo "  cmd: $*"
  echo "  at:  $(date '+%Y-%m-%d %H:%M:%S')"
  echo "============================================================"
  # We deliberately do NOT swallow output — the controller wants to see
  # what each phase did. Use `2>&1` so build errors land in the same stream.
  "$@"
  local rc=$?
  local end
  end=$(date +%s)
  echo "[Phase] $label: exit=$rc  duration=$((end - start))s"
  return $rc
}

#--- 1. TypeScript check --------------------------------------------------
phase "1/4 tsc --noEmit" \
  bash -c "cd platform && npx tsc --noEmit"

#--- 2. Next.js production build -----------------------------------------
# May take minutes on first run; allow up to 10 min for the build itself
# (the Bash tool timeout is set per-invocation, not per-phase).
phase "2/4 next build" \
  bash -c "cd platform && npm run build"

#--- 3. Phase 11 Python acceptance ---------------------------------------
phase "3/4 Phase 11 12-item acceptance" \
  bash -c "PYTHONPATH=scripts python scripts/factor_pipeline/e2e.py"

#--- 4. Phase 10b backward compatibility ---------------------------------
phase "4/4 Phase 10b E2E 8/8 backward compatibility" \
  bash -c "bash scripts/e2e-phase10b.sh"

echo
echo "============================================================"
echo "ALL PHASE 11 E2E PHASES PASSED"
echo "============================================================"
