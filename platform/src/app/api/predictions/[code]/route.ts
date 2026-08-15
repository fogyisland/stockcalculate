import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 4: last 90 days of predictions for one stock.
//
// Dynamic params are Promise<...> in Next 15; await inside the handler.
// We accept an optional ``?limit=N`` (default 90, capped at 365) so the
// frontend chart can ask for fewer points without a code change.
export const GET = apiHandler<{ code: string }>(async (req, { params }) => {
  await requirePermission("report:export");
  const { code } = await params;
  const limitRaw = req.nextUrl.searchParams.get("limit");
  const limit = Math.min(365, Math.max(1, Number(limitRaw ?? "90") || 90));

  const rows = await prisma.prediction.findMany({
    where: { code },
    orderBy: { tradeDate: "desc" },
    take: limit,
  });

  return NextResponse.json({ code, count: rows.length, history: rows });
});