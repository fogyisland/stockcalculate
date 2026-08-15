import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { JobManager } from "@/lib/job-manager";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 8: manual trigger for ``factor_pipeline backtest``.
//
// Same routing as ``retrain`` — JobManager.triggerManual + params
// discriminator. See job-manager.ts:438-465 for how ``pipelineCmd``
// becomes the python -m factor_pipeline subcommand.
//
// Returns 201 with the new CollectionJob row. Caller polls
// /api/reports/{id}/logs for stdout/stderr; status changes are
// observable via /api/jobs/{id}.
export const POST = apiHandler(async (_req: NextRequest) => {
  await requirePermission("report:config");
  const job = await JobManager.getInstance().triggerManual("report", {
    type: "factor_pipeline",
    pipelineCmd: "backtest",
  });
  return NextResponse.json({ job }, { status: 201 });
});