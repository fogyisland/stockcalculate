import path from "path";
import { promises as fs } from "fs";
import { NextRequest, NextResponse } from "next/server";
import { DuckDBInstance } from "@duckdb/node-api";
import { prisma } from "@/lib/prisma";
import { apiHandler, NotFoundError } from "@/lib/api-error";
import { requirePermission } from "@/lib/auth";
import type { BacktestDetailResponse, TradeRow } from "@/lib/backtest-types";

export const runtime = "nodejs";

/**
 * Phase 6 T4 — user-facing GET /api/backtest/[id] detail.
 *
 * Looks up the run by runId, enforces ownership (returns 404, not 403, on
 * mismatch so we don't leak run existence to non-owners), then reads the
 * trade-by-trade parquet at `detailPath` and assembles the detail DTO.
 *
 * Corrections vs. the original brief:
 *   - session uses `id`, not `userId`; admin override uses
 *     `permissions.includes('report:config')`, not an `isAdmin` flag.
 *   - Reads parquet via @duckdb/node-api (`DuckDBInstance.create()` +
 *     `conn.runAndReadAll()`), matching T3 and `data-service.ts`.
 *   - `detailPath` may already be absolute (older rows written by Python
 *     `str(Path)` on Windows), so `path.isAbsolute(...)` decides whether to
 *     join against cwd. A plain `path.join(cwd, abs)` would double up on
 *     Windows and produce a malformed root.
 *   - On missing / unreadable parquet, returns `trades: []` — never 500s.
 *   - `tradeCount` on the run row is the actual row count from the parquet,
 *     not a (non-existent) DB column.
 *   - Strategy is parsed from the runId (no DB column) using the same logic
 *     as T3: `runId.split('_').slice(3).join('_')`.
 */
export const GET = apiHandler<{ id: string }>(async (
  _req: NextRequest,
  context: { params: Promise<{ id: string }> },
) => {
  const session = await requirePermission("backtest:run");
  const { id: runId } = await context.params;

  const row = await prisma.backtestRun.findUnique({ where: { runId } });
  const isAdmin = session.permissions.includes("report:config");
  if (!row || (row.userId !== session.id && !isAdmin)) {
    // 404 (not 403) on ownership mismatch — don't leak existence to outsiders.
    throw new NotFoundError("run not found or not accessible");
  }

  const trades = await readTradesParquet(row.detailPath);
  const decisionDates = new Set(trades.map((t) => t.tradeDate)).size;

  const payload: BacktestDetailResponse = {
    run: {
      runId: row.runId,
      strategy: parseStrategy(row.runId),
      startDate: row.startDate,
      endDate: row.endDate,
      modelVersion: row.modelVersion,
      totalReturn: row.totalReturn,
      sharpe: row.sharpe,
      maxDrawdown: row.maxDrawdown,
      hitRate: row.hitRate,
      winRate: row.winRate,
      tradeCount: trades.length,
      createdAt: row.createdAt.toISOString(),
      detailPath: row.detailPath ?? "",
    },
    trades,
    decisionDates,
    isSingleDay: decisionDates === 1,
  };
  return NextResponse.json(payload);
});

/** Drop the `bt_<ts>_<hash>_` prefix and re-join the remainder. See T3. */
function parseStrategy(runId: string): string {
  const parts = runId.split("_");
  if (parts.length <= 3) return "";
  return parts.slice(3).join("_");
}

/**
 * Read the trades parquet for a run. Returns [] on any failure so the detail
 * page never 500s — Phase 6 housekeeping may legitimately produce runs whose
 * parquet has been archived away, and the frontend renders gracefully.
 */
async function readTradesParquet(detailPath: string | null): Promise<TradeRow[]> {
  if (!detailPath) return [];
  const absPath = path.isAbsolute(detailPath)
    ? detailPath
    : path.join(process.cwd(), detailPath);
  try {
    await fs.access(absPath);
  } catch {
    return [];
  }
  try {
    const instance = await DuckDBInstance.create();
    const conn = await instance.connect();
    try {
      const escaped = absPath.replace(/\\/g, "/").replace(/'/g, "''");
      const reader = await conn.runAndReadAll(
        `SELECT tradeDate, code, side, ret, probaStrong
         FROM read_parquet('${escaped}')
         ORDER BY tradeDate, code`,
      );
      const rows = reader.getRowObjects() as Array<{
        tradeDate: unknown;
        code: unknown;
        side: unknown;
        ret: unknown;
        probaStrong: unknown;
      }>;
      return rows.map((r) => ({
        tradeDate: stringifyDate(r.tradeDate),
        code: String(r.code),
        side: Number(r.side),
        ret: Number(r.ret),
        probaStrong: r.probaStrong == null ? null : Number(r.probaStrong),
      }));
    } finally {
      try {
        conn.closeSync();
      } catch {
        /* ignore */
      }
    }
  } catch (e) {
    console.warn(`[backtest detail] parquet read failed for ${detailPath}:`, e);
    return [];
  }
}

/**
 * DuckDB returns DATE columns as `DuckDBDateValue { days: bigint }` on @duckdb/node-api.
 * Coerce to "YYYY-MM-DD" without depending on the JS Date constructor (epoch-based
 * arithmetic would be lossy for negative days). A bare string is returned unchanged.
 */
function stringifyDate(raw: unknown): string {
  if (typeof raw === "string") return raw;
  const days = (raw as { days?: bigint | number } | null)?.days;
  if (typeof days === "bigint" || typeof days === "number") {
    const ms = Number(days) * 86_400_000;
    // UTC-anchored; "tradeDate" columns are pure dates, no time-of-day, so the
    // local-vs-UTC offset doesn't matter — Date#toISOString gives YYYY-MM-DDTHH....
    // which we slice back to the date part.
    return new Date(ms).toISOString().slice(0, 10);
  }
  return "";
}
