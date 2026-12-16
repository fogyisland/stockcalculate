import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 3: top-N predictions for a date.
//
// GC-1 (time series): for v1 we return whatever is in the prediction
// table; the Python ``predict`` job writes only after T-day close
// (cron 17:00 Mon-Fri). If a request lands during market hours for
// today's date, the row simply won't exist yet — we don't 4xx, we just
// return an empty array.
//
// GC-4: only LightGBM+LR rows are written; no filter needed.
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

export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:export");
  const rawDate = req.nextUrl.searchParams.get("date");
  const requested = normalizeTradeDate(rawDate);
  // Without an explicit date we serve the newest trade date that actually
  // has predictions. The predict cron runs after the close, so between the
  // close and the cron (or when the parquet spine lags by a day — e.g. the
  // daily download has not finished yet) "today" has no rows and the page
  // would look empty even though yesterday's predictions are available.
  let date = requested;
  if (!date) {
    const latest = await prisma.prediction.findFirst({
      orderBy: { tradeDate: "desc" },
      select: { tradeDate: true },
    });
    date = latest?.tradeDate ?? todayInBeijing();
  }
  const limitRaw = req.nextUrl.searchParams.get("limit");
  // Clamp to [1, 200] — caller mistakes (limit=99999) shouldn't DOS the DB.
  const limit = Math.min(200, Math.max(1, Number(limitRaw ?? "20") || 20));

  const preds = await prisma.prediction.findMany({
    where: { tradeDate: date },
    orderBy: { probaStrong: "desc" },
    take: limit,
  });

  return NextResponse.json({ date, count: preds.length, predictions: preds });
});