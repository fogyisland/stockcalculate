import { NextRequest, NextResponse } from "next/server";
import { JobManager, TaskName, JobStatus } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("job:run");
  const sp = req.nextUrl.searchParams;
  const filter: { taskName?: TaskName; status?: JobStatus; limit?: number } = {};
  const tn = sp.get("taskName");
  const st = sp.get("status");
  if (tn) filter.taskName = tn as TaskName;
  if (st) filter.status = st as JobStatus;
  const limit = sp.get("limit");
  if (limit) filter.limit = Number(limit);
  const jobs = await JobManager.getInstance().listJobs(filter);
  return NextResponse.json({ jobs });
});
