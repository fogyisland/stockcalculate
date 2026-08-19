import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler, BadRequestError } from "@/lib/api-error";
import type { FactorAnalysisListResponse } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

// Phase 7 — paginated list of FactorAnalysisRun rows (admin only).
// Read-mostly: admin opens /admin/factors/runs to see prior runs.
// Mirror of /api/backtest list shape (Phase 6 T3).

export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");

  const { searchParams } = req.nextUrl;
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const limitRaw = parseInt(searchParams.get("limit") ?? "20", 10) || 20;
  const limit = Math.min(100, Math.max(1, limitRaw));

  const skip = (page - 1) * limit;

  const [rows, total] = await Promise.all([
    prisma.factorAnalysisRun.findMany({
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    prisma.factorAnalysisRun.count(),
  ]);

  const response: FactorAnalysisListResponse = {
    runs: rows.map((r) => ({
      runId: r.runId,
      endDate: r.endDate,
      lookback: r.lookback,
      status: r.status,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
      userId: r.userId,
      error: r.error,
    })),
    pagination: { page, pageSize: limit, total },
  };
  return NextResponse.json(response);
});
