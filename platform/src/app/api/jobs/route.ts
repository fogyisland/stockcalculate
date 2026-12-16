import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { JobManager, TaskName, JobStatus } from "@/lib/job-manager";
import { progressDirForTask, loadProgressByDir } from "@/lib/job-progress";
import { dataService, type ProgressInfo } from "@/lib/data-service";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

const PROGRESS_TTL_MS = 2_000;
const progressCache = new TtlCache<ProgressInfo>(3);

export const GET = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("job:run");
  const sp = req.nextUrl.searchParams;
  const filter: { taskName?: TaskName; status?: JobStatus; limit?: number } = {};
  const includeProgress = sp.get("includeProgress") === "1";
  const tn = sp.get("taskName");
  const st = sp.get("status");
  if (tn) filter.taskName = tn as TaskName;
  if (st) filter.status = st as JobStatus;
  const limit = sp.get("limit");
  if (limit) filter.limit = Number(limit);
  const jobs = await JobManager.getInstance().listJobs(filter);
  const progress: Record<number, ProgressInfo> = {};
  if (!includeProgress) return NextResponse.json({ jobs });
  const active = jobs.filter((job) => job.status === "running" || job.status === "pending");
  const byDir = await loadProgressByDir(
    active.map((job) => job.taskName),
    (dir) => progressCache.get(dir, PROGRESS_TTL_MS, () => dataService.getProgress(dir)),
  );
  for (const job of active) {
    const dir = progressDirForTask(job.taskName);
    const info = dir ? byDir[dir] : undefined;
    if (info) progress[job.id] = info;
  }
  return NextResponse.json({ jobs, progress });
});
