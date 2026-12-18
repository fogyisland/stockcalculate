import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 5: per-factor values for one (date, code).
//
// Returns the rows from ``dailyfactor`` keyed by (tradeDate, code,
// factorName). Each row carries ``factorValue`` (raw) and
// ``factorZscore`` (post-T4 normalization). The frontend plots these as
// a heatmap or radar chart per stock.
//
// Empty result is a 200 with ``factors: []`` — that's a legitimate
// response when compute_factors.py hasn't run for that date yet, or
// when the stock is outside the universe.
// Accepts both "YYYY-MM-DD" and "YYYYMMDD"; normalizes to compact YYYYMMDD
// to match the tradeDate column in MySQL. Mirrors scripts/factor_pipeline/
// compute_factors.py::_norm_date.
function normalizeTradeDate(input: string | null | undefined): string {
  if (!input) return "";
  return input.replace(/-/g, "");
}

// Beijing (UTC+8) default: shift +8h so the day boundary aligns with
// Asia/Shanghai, not UTC. Pattern matches platform/src/app/api/admin/
// reports/route.ts:94.
function todayInBeijing(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, "");
}

export const GET = apiHandler<{ code: string }>(async (req, { params }) => {
  await requirePermission("report:export");
  const { code } = await params;
  const rawDate = req.nextUrl.searchParams.get("date");
  const date = normalizeTradeDate(rawDate) || todayInBeijing();

  const [rows, catalog] = await Promise.all([
    prisma.dailyFactor.findMany({
      where: { code, tradeDate: date },
      orderBy: { factorName: "asc" },
    }),
    prisma.factorCatalog.findMany({
      select: { factorName: true, dimension: true },
    }),
  ]);
  const dimMap = new Map(catalog.map((c) => [c.factorName, c.dimension]));
  const factors = rows.map((r) => ({
    ...r,
    dimension: dimMap.get(r.factorName) ?? "other",
  }));

  return NextResponse.json({ code, date, count: factors.length, factors });
});