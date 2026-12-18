import path from "path";
import { promises as fs } from "fs";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { dataService } from "@/lib/data-service";
import { apiHandler } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import type { BacktestListResponse } from "@/lib/backtest-types";

export const runtime = "nodejs";

/**
 * Phase 6 T3 — user-scoped backtest run list.
 *
 * Filters `BacktestRun` by `session.id` (T1 added `userId Int?` + index;
 * T1-fix added `createdAt`). Pagination: `?page=N&limit=M` (1..100).
 *
 * Two derived fields are not columns on the table:
 *
 *   `strategy`  — parsed from the `runId` suffix. The T6 Python CLI builds
 *                 `runId = bt_<ts>_<hash>_<strategy>`, where `<strategy>` is
 *                 one of `topN_5_strong`, `topN_20_strong`, `topN_50_strong`,
 *                 `threshold_strong`, `long_short_top10` — all of which
 *                 themselves contain underscores. We drop the 3 leading
 *                 segments (`bt`, `<ts>`, `<hash>`) and re-join the rest;
 *                 `split('_').pop()` (as originally briefed) only recovers the
 *                 last token and would yield `strong` for the `topN_*_strong`
 *                 IDs.
 *
 *   `tradeCount` — derived by counting rows in the parquet at `detailPath`.
 *                  `detailPath` is stored as an absolute path by the factor
 *                  pipeline; legacy rows may hold a repo-relative string like
 *                  `data/factors/backtest/<dir>/<sid>.parquet`, which we
 *                  resolve against the app root. Either way we run a one-shot
 *                  `COUNT(*)` via DuckDB. A missing/unreadable file or a null
 *                  `detailPath` yields 0 so the list endpoint never 500s on
 *                  a side-effect of Phase 6 housekeeping.
 */
export const GET = apiHandler(async (req: NextRequest) => {
  const session = await requirePermission("backtest:run");
  const { searchParams } = new URL(req.url);
  const rawLimit = Number(searchParams.get("limit") ?? "20");
  const rawPage = Number(searchParams.get("page") ?? "1");
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 20, 1), 100);
  const page = Math.max(Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1, 1);
  const skip = (page - 1) * limit;

  // System-seeded runs (init page rebuilds them with userId = null) are
  // shared history visible to every user; personal runs stay owner-scoped.
  const visibility = { OR: [{ userId: session.id }, { userId: null }] };
  const [runs, total] = await Promise.all([
    prisma.backtestRun.findMany({
      where: visibility,
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.backtestRun.count({ where: visibility }),
  ]);

  const items = await Promise.all(
    runs.map(async (r) => ({
      runId: r.runId,
      strategy: parseStrategy(r.runId),
      startDate: r.startDate,
      endDate: r.endDate,
      modelVersion: r.modelVersion,
      totalReturn: r.totalReturn,
      sharpe: r.sharpe,
      maxDrawdown: r.maxDrawdown,
      hitRate: r.hitRate,
      winRate: r.winRate,
      tradeCount: await countParquetRows(r.detailPath),
      createdAt: r.createdAt.toISOString(),
    })),
  );

  const payload: BacktestListResponse = { runs: items, total, page, limit };
  return NextResponse.json(payload);
});

/**
 * Extract the strategy ID from a backtest runId. The T6 Python CLI builds
 * runIds of the form `bt_<ts>_<hash>_<strategy>` where the strategy is one
 * of the multi-token IDs (e.g. `topN_20_strong`). Drop the 3 leading
 * segments and re-join.
 */
function parseStrategy(runId: string): string {
  const parts = runId.split("_");
  if (parts.length <= 3) return "";
  return parts.slice(3).join("_");
}

/**
 * Count actual trades for a run via DuckDB. `detailPath` points at the
 * daily-PnL summary (`<sid>.parquet`); the trade rows live in the sibling
 * `<sid>_trades.parquet`. Skip rows carry ret = NaN and are excluded.
 * Returns 0 if the path is null, the file is missing, or DuckDB fails to
 * read it — this keeps the list endpoint robust against partial / orphaned
 * backtest output.
 */
async function countParquetRows(detailPath: string | null): Promise<number> {
  if (!detailPath) return 0;
  const tradesPath = detailPath.replace(/\.parquet$/, "_trades.parquet");
  const absPath = path.isAbsolute(tradesPath) ? tradesPath : path.join(process.cwd(), tradesPath);
  try {
    await fs.access(absPath);
  } catch {
    return 0;
  }
  try {
    return await dataService.withReadConnection(async (conn) => {
      const escaped = absPath.replace(/\\/g, "/").replace(/'/g, "''");
      const reader = await conn.runAndReadAll(
        `SELECT COUNT(*)::BIGINT AS n FROM read_parquet('${escaped}')
         WHERE ret IS NOT NULL AND NOT isnan(ret)`,
      );
      const rows = reader.getRowObjects() as Array<{ n: bigint | number }>;
      const n = rows[0]?.n ?? 0;
      return Number(n);
    });
  } catch (e) {
    console.warn(`[backtest list] parquet count failed for ${tradesPath}:`, e);
    return 0;
  }
}