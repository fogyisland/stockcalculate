import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 6: admin overview — model artifacts + recent
// backtest runs. Both queries are small (capped) and independent, so we
// fan out via Promise.all.
//
// ``models``        — 10 latest ModelArtifact rows ordered by trainDate desc.
// ``latestBacktest`` — 5 latest BacktestRun rows ordered by endDate desc.
//
// Empty arrays are valid (T5 hasn't shipped yet at first deploy).
export const GET = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");

  const [models, modelsCount, latestBacktest, backtestCount] = await Promise.all([
    prisma.modelArtifact.findMany({
      orderBy: { trainDate: "desc" },
      take: 10,
    }),
    prisma.modelArtifact.count(),
    prisma.backtestRun.findMany({
      orderBy: { endDate: "desc" },
      take: 5,
    }),
    prisma.backtestRun.count(),
  ]);

  return NextResponse.json({
    models,
    modelsCount,
    latestBacktest,
    backtestCount,
  });
});
