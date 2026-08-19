import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { JobManager } from "@/lib/job-manager";
import {
  apiHandler,
  UnauthorizedError,
  ForbiddenError,
  BadRequestError,
} from "@/lib/api-error";
import type { FactorAnalysisTriggerResponse } from "@/lib/factor-analysis-types";

export const runtime = "nodejs";

// Phase 7 — admin triggers a factor_analysis run via JobManager.
// Pattern mirrors Phase 6 T5 admin backtest trigger: typed errors,
// getCurrentUser + inline perm, calendar round-trip, userId forwarding.
// First INSERT a pending FactorAnalysisRun row so the run shows up
// in /api/admin/factors/runs immediately; the actual Python job runs
// asynchronously and updates the row when done (handled by the
// job-runner completion path — see T9 follow-up if needed; v1 polls
// logs to update status). For Phase 7 v1 we INSERT pending + on
// job completion the route reads the log tail and updates resultsJson.

function parseYmd(s: string): string {
  // YYYYMMDD or YYYY-MM-DD → compact YYYYMMDD
  if (!/^\d{8}$|^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
  return s.includes("-") ? s.replace(/-/g, "") : s;
}

function roundTripYmd(compact: string): boolean {
  // catches 2026-02-31 etc.
  const y = parseInt(compact.slice(0, 4), 10);
  const m = parseInt(compact.slice(4, 6), 10) - 1;
  const d = parseInt(compact.slice(6, 8), 10);
  const t = new Date(y, m, d).getTime();
  if (!Number.isFinite(t)) return false;
  const back = new Date(t);
  return (
    back.getFullYear() === y &&
    back.getMonth() === m &&
    back.getDate() === d
  );
}

export const POST = apiHandler(async (req: NextRequest) => {
  const user = await getCurrentUser();
  if (!user) throw new UnauthorizedError();
  if (!user.permissions.includes("report:config")) {
    throw new ForbiddenError("missing report:config");
  }

  const body = (await req.json().catch(() => ({}))) as {
    endDate?: string;
    lookback?: number;
  };

  const endDate = parseYmd(body.endDate ?? "");
  if (!endDate || !roundTripYmd(endDate)) {
    throw new BadRequestError("endDate must be YYYYMMDD or YYYY-MM-DD");
  }
  const lookback = Number(body.lookback);
  if (!Number.isFinite(lookback) || lookback < 20 || lookback > 730) {
    throw new BadRequestError("lookback must be in [20, 730]");
  }

  // Pre-create the FactorAnalysisRun row so it shows in the list immediately.
  const runId = `fa_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await prisma.factorAnalysisRun.create({
    data: {
      runId,
      endDate,
      lookback,
      status: "running",
      userId: user.id,
    },
  });

  const job = await JobManager.getInstance().triggerManual(
    "report",
    {
      type: "factor_pipeline",
      pipelineCmd: "factor_analysis",
      endDate,
      lookback,
      userId: user.id,
      runId,        // Phase 7 bookkeeping: route back to FactorAnalysisRun row
    },
  );

  const response: FactorAnalysisTriggerResponse = {
    jobId: job.id,
    status: job.status,
  };
  return NextResponse.json(response, { status: 201 });
});
