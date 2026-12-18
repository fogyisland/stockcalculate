import { NextResponse } from "next/server";
import { promises as fs } from "fs";
import path from "path";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { dataService, type MarketBreakdown } from "@/lib/data-service";
import { JobManager, JobRecord } from "@/lib/job-manager";
import { prisma } from "@/lib/prisma";
import { TtlCache } from "@/lib/ttl-cache";
import { DATA_DIR } from "@/lib/app-paths";

export const runtime = "nodejs";

const STATS_TTL_MS = 10_000;
const statsCache = new TtlCache<DashboardStats>(4);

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
  const adjustDir = path.join(DATA_DIR, "adjust_factors");
  try {
    const files = await fs.readdir(adjustDir);
    return files.filter(f => f.endsWith(".parquet") && !f.startsWith("_")).length;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.error("countAdjustFactors failed:", err);
    return 0;
  }
}

async function loadDashboardStats(): Promise<DashboardStats> {
  await dataService.init();
  const adjustCountPromise = countAdjustFactors();
  const jobsPromise = Promise.all([
    JobManager.getInstance().listJobs({ limit: 5 }),
    prisma.collectionJob.count({
      where: { status: { in: ["pending", "running"] } }
    }),
    prisma.collectionJob.count({ where: { status: "done" } }),
    prisma.collectionJob.count({ where: { status: "failed" } })
  ]);

  // These operations own separate read connections, so they can execute in
  // parallel without competing with screener or chart queries on the main conn.
  const [{ total: totalStocks }, dailyProgress, lastDailyDate, lastMinuteDate, byMarket] =
    await Promise.all([
      dataService.listStocks({ page: 1, pageSize: 1 }),
      dataService.getProgress("daily"),
      dataService.getLatestDailyDate(),
      dataService.getLatestMinuteDate(),
      dataService.getMarketBreakdown(),
    ]);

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
    const stats = await statsCache.get("stats", STATS_TTL_MS, loadDashboardStats);
    return NextResponse.json(stats);
  } catch (err) {
    console.error("dashboard/stats failed:", err);
    return NextResponse.json({ error: "internal error", code: "internal" }, { status: 500 });
  }
});
