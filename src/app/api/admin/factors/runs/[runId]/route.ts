import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler, NotFoundError } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = apiHandler<{ runId: string }>(
  async (_req: NextRequest, { params }) => {
    await requirePermission("report:config");
    const { runId } = await params;
    const row = await prisma.factorAnalysisRun.findUnique({
      where: { runId },
    });
    if (!row) throw new NotFoundError(`run not found: ${runId}`);
    let icIr: unknown = [];
    if (row.resultsJson) {
      try {
        const parsed = JSON.parse(row.resultsJson);
        icIr = parsed.icIr ?? [];
      } catch {
        icIr = [];
      }
    }
    return NextResponse.json({
      runId: row.runId,
      endDate: row.endDate,
      lookback: row.lookback,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      userId: row.userId,
      error: row.error,
      resultsJson: row.resultsJson,
      icIr,
    });
  },
);
