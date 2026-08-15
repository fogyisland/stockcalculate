import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { JobManager } from "@/lib/job-manager";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 7: manual trigger for ``factor_pipeline retrain``.
//
// Goes through JobManager.triggerManual (NOT a direct spawn) so:
//   * a CollectionJob row is created (visible in /api/jobs + /api/reports)
//   * the existing concurrency guard (``currentProc``) is respected
//   * stdout/stderr land in ``logTail`` (visible via /api/reports/{id}/logs)
//   * HTTP status is 201 with the jobId, matching the Phase 10b contract.
//
// The ``pipelineCmd`` discriminator in params is what
// ``JobManager.buildCommand`` reads to pick
// ``python -m factor_pipeline retrain`` vs the stock_research /
// screener_result paths. See platform/src/lib/job-manager.ts:438-465
// and platform/src/lib/factor-jobs.ts:25-52.
export const POST = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");
  const job = await JobManager.getInstance().triggerManual("report", {
    type: "factor_pipeline",
    pipelineCmd: "retrain",
  });
  return NextResponse.json({ job }, { status: 201 });
});