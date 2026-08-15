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
export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:export");
  const date =
    req.nextUrl.searchParams.get("date") ??
    new Date().toISOString().slice(0, 10);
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