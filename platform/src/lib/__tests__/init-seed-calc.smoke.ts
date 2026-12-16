/**
 * Smoke test for pure helpers backing the admin database initialization page.
 * Run: npx tsx --test platform/src/lib/__tests__/init-seed-calc.smoke.ts
 */
import {
  buildFeatureImportanceJson,
  computeBacktestMetrics,
  normalizeCode,
  parseBacktestCreatedAt,
  parseDbDateTime,
  parseStockNameMap,
  parseVersionTimestamp,
  parseVersionTrainDate,
  resolveWeekStart,
} from "../init-seed-calc";

let failures = 0;
function check(label: string, condition: boolean, detail?: string): void {
  if (condition) {
    console.log(`  PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`  FAIL  ${label}${detail ? ` :: ${detail}` : ""}`);
  }
}

function close(left: number, right: number, epsilon = 1e-9): boolean {
  return Math.abs(left - right) <= epsilon;
}

console.log("\n=== backtest metrics (mirrors backtest.py::_metrics) ===");
{
  const metrics = computeBacktestMetrics(
    [0.01, -0.02, 0.03],
    [
      { ret: 0.05, predClass: "strong" },
      { ret: -0.01, predClass: "strong" },
      { ret: 0.02, predClass: "mid" },
    ],
  );
  const expectedTotal = 1.01 * 0.98 * 1.03 - 1;
  check("total return compounds daily pnl", close(metrics.totalReturn, expectedTotal));
  check("win rate counts ret > 0", close(metrics.winRate, 2 / 3));
  check("hit rate counts strong trades above 3%", close(metrics.hitRate, 0.5));
  check("max drawdown is negative", close(metrics.maxDrawdown, -0.02));
  check("empty input returns zeros", computeBacktestMetrics([], []).totalReturn === 0);
  const single = computeBacktestMetrics([0.02], []);
  check("single observation sharpe is 0", single.sharpe === 0);
}

console.log("\n=== code + date normalization ===");
{
  check("normalize sz.000001", normalizeCode("sz.000001") === "000001");
  check("normalize sh.600000", normalizeCode("sh.600000") === "600000");
  check("pad bare code", normalizeCode("1") === "000001");
  const monday = resolveWeekStart(new Date(2026, 11, 16, 10, 30));
  check("resolveWeekStart returns Monday", monday === "2026-12-14", monday);
  const sunday = resolveWeekStart(new Date(2026, 11, 20, 23, 59));
  check("resolveWeekStart Sunday maps to same week", sunday === "2026-12-14", sunday);
  check(
    "parseVersionTrainDate extracts YYYYMMDD",
    parseVersionTrainDate("v20260815160203") === "20260815",
  );
  check("parseVersionTrainDate rejects junk", parseVersionTrainDate("model") === null);
  const versionTs = parseVersionTimestamp("v20261216211930");
  check(
    "parseVersionTimestamp parses the full training timestamp",
    versionTs !== null &&
      versionTs.getFullYear() === 2026 &&
      versionTs.getMonth() === 11 &&
      versionTs.getDate() === 16 &&
      versionTs.getHours() === 21 &&
      versionTs.getMinutes() === 19 &&
      versionTs.getSeconds() === 30,
  );
  check("parseVersionTimestamp rejects junk", parseVersionTimestamp("v2026") === null);
  const createdAt = parseBacktestCreatedAt("bt_20260815162444_7e9563");
  check(
    "parseBacktestCreatedAt parses local timestamp",
    createdAt !== null &&
      createdAt.getFullYear() === 2026 &&
      createdAt.getMonth() === 7 &&
      createdAt.getDate() === 15 &&
      createdAt.getHours() === 16 &&
      createdAt.getMinutes() === 24 &&
      createdAt.getSeconds() === 44,
  );
}

console.log("\n=== stock list csv + feature importance ===");
{
  const map = parseStockNameMap(
    '\uFEFFcode,name\n000001,平安银行\n000002,"万科A,测试"\n',
  );
  check("stock csv parsed with BOM and quoted commas", map.get("000001") === "平安银行" && map.get("000002") === "万科A,测试");
  const feature = buildFeatureImportanceJson([
    { n: "close_momentum_20d", i: 0.936 },
    { n: "volume_ratio", i: 0.7561 },
  ]);
  check(
    "feature importance rounds to 4 decimals compactly",
    feature === '[{"n":"close_momentum_20d","i":0.936},{"n":"volume_ratio","i":0.7561}]',
    feature ?? "null",
  );
  check("feature importance null on bad input", buildFeatureImportanceJson("x") === null);
  const tooLong = buildFeatureImportanceJson(
    [
      { n: "a".repeat(120), i: 0.5 },
      { n: "b".repeat(120), i: 0.4 },
    ],
    191,
  );
  check("feature importance drops entries to fit column", tooLong === null || tooLong.length <= 191);
}

console.log("\n=== DB datetime parsing ===");
{
  const parsed = parseDbDateTime("2026-12-16T08:00:30.203");
  check("ISO text without timezone treated as UTC", parsed.toISOString() === "2026-12-16T08:00:30.203Z");
  const parsedSpace = parseDbDateTime("2026-12-16 08:00:30.203456");
  check("MySQL space format normalized", parsedSpace.toISOString() === "2026-12-16T08:00:30.203Z");
}

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll init seed calc checks passed");
