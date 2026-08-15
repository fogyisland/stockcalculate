import { NextRequest, NextResponse } from "next/server";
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
export const GET = apiHandler<{ code: string }>(async (req, { params }) => {
  await requirePermission("report:export");
  const { code } = await params;
  const date =
    req.nextUrl.searchParams.get("date") ??
    new Date().toISOString().slice(0, 10);

  const rows = await prisma.dailyFactor.findMany({
    where: { code, tradeDate: date },
    orderBy: { factorName: "asc" },
  });

  return NextResponse.json({ code, date, count: rows.length, factors: rows });
});