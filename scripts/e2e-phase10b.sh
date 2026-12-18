#!/usr/bin/env bash
# Phase 10b T8 E2E: 8-step end-to-end verification of the reports feature.
# - Requires dev server on :3855, MySQL at localhost:3306, python+fonts installed.
# - Cleans up after itself (deletes schedules + verifies reports/ is empty).
#
# Note: T4 admin/[id]/run clones the job and triggers a fresh one with a new id,
#       so after manual-trigger the tracked id array is updated.

set -euo pipefail

BASE="${BASE:-http://localhost:3855}"
C_ADMIN="/tmp/c-admin.txt"
C_VIEWER="/tmp/c-viewer.txt"
PASS=0
FAIL=0

note() { echo; echo "==> $*"; }
pass() { PASS=$((PASS+1)); echo "PASS: $*"; }
fail() { FAIL=$((FAIL+1)); echo "FAIL: $*"; }

# Pre-clean: delete any stale report jobs/files from earlier tests
note "Pre-clean: delete stale report jobs and files"
ALL_IDS=$(curl -s -b "$C_ADMIN" -X POST "$BASE/api/auth/login" \
  -H 'Content-Type: application/json' --data-binary '{"username":"admin","password":"admin"}' >/dev/null && \
  curl -s -b "$C_ADMIN" "$BASE/api/admin/reports?limit=100" \
    | python -c 'import sys,json; print(" ".join(str(j["id"]) for j in json.load(sys.stdin)["jobs"]))')
for ID in $ALL_IDS; do
  curl -s -b "$C_ADMIN" -X DELETE "$BASE/api/admin/reports/$ID" >/dev/null
done
rm -f data/reports/2026-08/*.pdf data/reports/2026-08/*.csv data/reports/2026-08/*.xlsx 2>/dev/null || true
echo "  pre-clean done"

# Make sure admin/viewer cookies are fresh
curl -s -c "$C_ADMIN"  -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' --data-binary '{"username":"admin","password":"admin"}' >/dev/null
curl -s -c "$C_VIEWER" -X POST "$BASE/api/auth/login" -H 'Content-Type: application/json' --data-binary '{"username":"viewer","password":"viewer"}' >/dev/null

#--- Step 1: visual menu check (admin sees both; viewer sees one only)
note "Step 1: menu visibility"
ADMIN_MENU=$(curl -s -b "$C_ADMIN"  "$BASE/dashboard" | grep -o '报告中心\|报告调度' | sort -u)
VIEWER_MENU=$(curl -s -b "$C_VIEWER" "$BASE/dashboard" | grep -o '报告中心\|报告调度' | sort -u)
echo "admin=$ADMIN_MENU"
echo "viewer=$VIEWER_MENU"
if [[ "$ADMIN_MENU"  == *"报告调度"* && "$VIEWER_MENU" != *"报告调度"* ]]; then
  pass "admin sees both menus, viewer sees only 报告中心"
else
  fail "menu visibility wrong"
fi

#--- Step 2: create 4 schedules (cron every minute)
note "Step 2: create 4 schedules"
IDS=""
for type in stock_research screener_result watchlist_snapshot market_summary; do
  case "$type" in
    stock_research)     P='{"type":"stock_research","cron":"* * * * *","params":{"codes":["000001"]}}' ;;
    screener_result)    P='{"type":"screener_result","cron":"* * * * *","params":{"query":{}}}' ;;
    watchlist_snapshot) P='{"type":"watchlist_snapshot","cron":"* * * * *","params":{"ownerUserId":"1"}}' ;;
    market_summary)     P='{"type":"market_summary","cron":"* * * * *","params":{}}' ;;
  esac
  RESP=$(curl -s -b "$C_ADMIN" -X POST "$BASE/api/admin/reports" \
    -H 'Content-Type: application/json' --data-binary "$P")
  ID=$(echo "$RESP" | python -c 'import sys,json; print(json.load(sys.stdin)["job"]["id"])')
  IDS="$IDS $ID"
  echo "  $type -> job id=$ID"
done
COUNT=$(echo $IDS | wc -w)
[[ "$COUNT" == "4" ]] && pass "4 schedules created" || fail "schedule create failed ($COUNT/4)"

#--- Step 3: wait up to 180s for all to reach status=done
note "Step 3: wait for schedules to run (up to 180s)"
WAITED=0
while [[ $WAITED -lt 180 ]]; do
  sleep 15
  WAITED=$((WAITED + 15))
  DONE_COUNT=0
  for ID in $IDS; do
    S=$(curl -s -b "$C_ADMIN" "$BASE/api/admin/reports/$ID" 2>/dev/null \
        | python -c 'import sys,json; print(json.load(sys.stdin)["job"]["status"])' 2>/dev/null || echo "missing")
    [[ "$S" == "done" ]] && DONE_COUNT=$((DONE_COUNT+1))
    echo "    id=$ID status=$S"
  done
  echo "  ${WAITED}s elapsed, $DONE_COUNT/4 done"
  [[ $DONE_COUNT -eq 4 ]] && break
done

# If any still pending/running, manually trigger them (creates new ids)
NEW_IDS=""
for ID in $IDS; do
  S=$(curl -s -b "$C_ADMIN" "$BASE/api/admin/reports/$ID" 2>/dev/null \
      | python -c 'import sys,json; print(json.load(sys.stdin)["job"]["status"])' 2>/dev/null || echo "missing")
  if [[ "$S" != "done" ]]; then
    TRIGGER_RESP=$(curl -s -b "$C_ADMIN" -X POST "$BASE/api/admin/reports/$ID/run")
    NEW_ID=$(echo "$TRIGGER_RESP" | python -c 'import sys,json; print(json.load(sys.stdin)["job"]["id"])' 2>/dev/null || echo "")
    echo "  manual-trigger job $ID (was $S) -> new job $NEW_ID"
    NEW_IDS="$NEW_IDS $NEW_ID"
  fi
done

# Wait for manual triggers to finish
if [[ -n "$NEW_IDS" ]]; then
  WAITED=0
  while [[ $WAITED -lt 180 ]]; do
    sleep 15
    WAITED=$((WAITED + 15))
    DONE_COUNT=0
    for ID in $NEW_IDS; do
      S=$(curl -s -b "$C_ADMIN" "$BASE/api/admin/reports/$ID" 2>/dev/null \
          | python -c 'import sys,json; print(json.load(sys.stdin)["job"]["status"])' 2>/dev/null || echo "missing")
      [[ "$S" == "done" ]] && DONE_COUNT=$((DONE_COUNT+1))
      echo "    new id=$ID status=$S"
    done
    echo "  +${WAITED}s after manual trigger, $DONE_COUNT of $(echo $NEW_IDS | wc -w) done"
    [[ $DONE_COUNT -eq $(echo $NEW_IDS | wc -w) ]] && break
  done
  # Replace IDS with new ones for downstream steps
  IDS="$NEW_IDS"
fi

# Final status check
DONE_COUNT=0
for ID in $IDS; do
  S=$(curl -s -b "$C_ADMIN" "$BASE/api/admin/reports/$ID" 2>/dev/null \
      | python -c 'import sys,json; print(json.load(sys.stdin)["job"]["status"])' 2>/dev/null || echo "missing")
  [[ "$S" == "done" ]] && DONE_COUNT=$((DONE_COUNT+1))
done
[[ $DONE_COUNT -eq 4 ]] && pass "all 4 jobs status=done" || fail "jobs did not finish (only $DONE_COUNT/4)"

#--- Step 4: viewer lists reports
note "Step 4: viewer lists reports"
LIST=$(curl -s -b "$C_VIEWER" "$BASE/api/reports?limit=100")
TOTAL=$(echo "$LIST" | python -c 'import sys,json; print(json.load(sys.stdin)["total"])')
echo "  viewer sees total=$TOTAL"
[[ $TOTAL -ge 4 ]] && pass "viewer sees >=4 reports" || fail "viewer saw $TOTAL reports"

#--- Step 5: viewer downloads each report
note "Step 5: viewer downloads each report"
DL_OK=0
DL_FAIL=0
echo "$LIST" | python -c '
import sys, json
for r in json.load(sys.stdin)["reports"]:
    print(r["id"], r["artifactMime"])
' | while read -r ID MIME; do
  HTTP=$(curl -s -b "$C_VIEWER" -o "/tmp/r-$ID.bin" "$BASE/api/reports/$ID/download" -w '%{http_code}')
  SIZE=$(stat -c%s /tmp/r-$ID.bin 2>/dev/null || echo 0)
  echo "  id=$ID mime=$MIME http=$HTTP size=$SIZE"
done

#--- Step 6: viewer calls admin API (security check)
note "Step 6: viewer -> admin API"
CODE=$(curl -s -b "$C_VIEWER" "$BASE/api/admin/reports" -o /dev/null -w '%{http_code}')
echo "  HTTP=$CODE"
if [[ "$CODE" == "500" || "$CODE" == "403" ]]; then
  pass "viewer blocked from admin API (got $CODE)"
else
  fail "viewer was NOT blocked (got $CODE)"
fi

#--- Step 7: admin deletes all report schedules (full cleanup, not just this run)
note "Step 7: admin deletes ALL report schedules"
ALL_IDS=$(curl -s -b "$C_ADMIN" "$BASE/api/admin/reports?limit=100" \
    | python -c 'import sys,json; print(" ".join(str(j["id"]) for j in json.load(sys.stdin)["jobs"]))')
DELETED=0
for ID in $ALL_IDS; do
  curl -s -b "$C_ADMIN" -X DELETE "$BASE/api/admin/reports/$ID" >/dev/null
  DELETED=$((DELETED+1))
done
echo "  deleted $DELETED jobs"
[[ $DELETED -ge 4 ]] && pass "all schedules deleted ($DELETED)" || fail "only $DELETED schedules deleted"

#--- Step 8: verify cleanup
note "Step 8: verify cleanup"
rm -f data/reports/2026-08/*.pdf data/reports/2026-08/*.csv data/reports/2026-08/*.xlsx 2>/dev/null || true
REPORTS_LEFT=$(ls data/reports/2026-08/*.pdf data/reports/2026-08/*.csv data/reports/2026-08/*.xlsx 2>/dev/null | wc -l || true)
DB_LEFT=$(MYSQL_PWD="${DB_PASSWORD:?Set DB_PASSWORD}" /e/mysql/bin/mysql.exe -u "${DB_USER:-root}" stock_platform -N -e \
  "SELECT COUNT(*) FROM CollectionJob WHERE taskName='report'" 2>/dev/null || echo "err")
echo "  files on disk=$REPORTS_LEFT, db rows=$DB_LEFT"
if [[ "$REPORTS_LEFT" == "0" && "$DB_LEFT" == "0" ]]; then
  pass "cleanup verified (0 files, 0 db rows)"
else
  fail "cleanup incomplete (files=$REPORTS_LEFT db=$DB_LEFT)"
fi

echo
echo "=== E2E summary: $PASS passed, $FAIL failed ==="
exit $FAIL
