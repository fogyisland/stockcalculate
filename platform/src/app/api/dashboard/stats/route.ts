import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService } from "@/lib/data-service";
import { JobManager, JobRecord } from "@/lib/job-manager";
import { prisma } from "@/lib/prisma";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

const STATS_TTL_MS = 10_000;
const statsCache = new TtlCache<DashboardStats>(4);

type DuckDbReader = {
  getRowObjects: () => Record<string, unknown>[];
};

type DuckDbConnection = {
  runAndReadAll: (sql: string) => Promise<DuckDbReader>;
};

interface MarketBreakdown {
  sh: number;
  sz: number;
  bj: number;
}

interface DashboardStats {
  totalStocks: number;
  withDaily: number;
  withAdjust: number;
  lastDailyDate: string | null;
  lastMinuteDate: string | null;
  byMarket: MarketBreakdown;
  recentJobs: JobRecord[];
  runningJobs: number;
  jobTotals: { done: number; failed: number };
}

async function countAdjustFactors(): Promise<number> {
  const adjustDir = path.resolve(process.cwd(), "..", "data", "adjust_factors");
  try {
    const files = await fs.readdir(adjustDir);
    return files.filter(f => f.endsWith(".parquet") && !f.startsWith("_")).length;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.error("countAdjustFactors failed:", err);
    return 0;
  }
}

async function queryMaxDay(
  conn: DuckDbConnection,
  pattern: string,
  column: string
): Promise<string | null> {
  try {
    const reader = await conn.runAndReadAll(
      `SELECT MAX(${column}) AS last FROM read_parquet('${pattern}')`
    );
    const rows = reader.getRowObjects() as { last: unknown }[];
    const raw = rows[0]?.last;
    if (raw == null) return null;
    const text = String(raw);
    return text.length >= 10 ? text.slice(0, 10) : text;
  } catch (err) {
    console.error(`queryMaxDay failed for ${pattern}:`, err);
    return null;
  }
}

async function getMarketBreakdown(conn: DuckDbConnection): Promise<MarketBreakdown> {
  const fallback: MarketBreakdown = { sh: 0, sz: 0, bj: 0 };
  try {
    const reader = await conn.runAndReadAll(
      `SELECT market, COUNT(*) AS n FROM stock_list GROUP BY market`
    );
    const rows = reader.getRowObjects() as { market: string; n: number }[];
    const out: MarketBreakdown = { ...fallback };
    for (const row of rows) {
      const n = Number(row.n);
      const m = row.market;
      if (m === "上交所" || m === "SH") out.sh += n;
      else if (m === "深交所" || m === "SZ") out.sz += n;
      else if (m === "北交所" || m === "BJ") out.bj += n;
    }
    return out;
  } catch (err) {
    console.error("getMarketBreakdown failed:", err);
    return fallback;
  }
}

async function loadDashboardStats(): Promise<DashboardStats> {
  await dataService.init();
  // Access the internal singleton connection. `dataService` keeps a single
  // conn open; we share it here to avoid spawning one per request.
  const conn = (dataService as unknown as { state: { conn: DuckDbConnection } }).state.conn;

  // Prisma / filesystem work is independent of DuckDB — start it up front so
  // the DB round-trips overlap with the parquet reads below.
  const adjustCountPromise = countAdjustFactors();
  const jobsPromise = Promise.all([
    JobManager.getInstance().listJobs({ limit: 5 }),
    prisma.collectionJob.count({
      where: { status: { in: ["pending", "running"] } }
    }),
    prisma.collectionJob.count({ where: { status: "done" } }),
    prisma.collectionJob.count({ where: { status: "failed" } })
  ]);

  // DuckDB queries stay sequential: the shared connection must not run
  // overlapping statements. With the materialized snapshot these reads are
  // cheap (stock_list / _progress / small minute parquets), and the daily max
  // date no longer scans the whole daily glob.
  const { total: totalStocks } = await dataService.listStocks({ page: 1, pageSize: 1 });
  const dailyProgress = await dataService.getProgress("daily");
  const lastDailyDate = await dataService.getLatestDailyDate();

  const dataDir = path.resolve(process.cwd(), "..", "data").replace(/\\/g, "/");
  // 分钟线目录里同时混放 5 分钟（`day`）与 10 分钟文件，所以指定列名与精确的文件模式。
  const lastMinuteDate = await queryMaxDay(
    conn,
    `${dataDir}/minute_5m/*_5m.parquet`,
    "day"
  );
  const byMarket = await getMarketBreakdown(conn);

  const [recentJobs, runningJobs, doneCount, failedCount] = await jobsPromise;
  const withAdjust = await adjustCountPromise;

  return {
    totalStocks,
    withDaily: dailyProgress.total,
    withAdjust,
    lastDailyDate,
    lastMinuteDate,
    byMarket,
    recentJobs,
    runningJobs,
    jobTotals: { done: doneCount, failed: failedCount }
  };
}

export const GET = withApiErrorMapping(async () => {
  await requirePermission("data:read");
  try {
    // Dashboard polls every 30s per client; a short shared TTL + in-flight
    // dedupe avoids repeating expensive DuckDB parquet scans for each viewer.
    const stats = await statsCache.get("stats", STATS_TTL_MS, loadDashboardStats);
    return NextResponse.json(stats);
  } catch (err) {
    // Keep internal DuckDB / Prisma details in the server log only.
    console.error("dashboard/stats failed:", err);
    return NextResponse.json({ error: "internal error", code: "internal" }, { status: 500 });
  }
});
