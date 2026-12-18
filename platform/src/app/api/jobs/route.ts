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
  const VALID_TASKS: readonly string[] = ["stock_list", "daily", "minute", "adjust_factors", "report"];
  const VALID_STATUSES: readonly string[] = ["pending", "running", "done", "failed"];
  if (tn) {
    if (!VALID_TASKS.includes(tn)) return NextResponse.json({ error: "invalid taskName" }, { status: 400 });
    filter.taskName = tn as TaskName;
  }
  if (st) {
    if (!VALID_STATUSES.includes(st)) return NextResponse.json({ error: "invalid status" }, { status: 400 });
    filter.status = st as JobStatus;
  }
  const rawLimit = sp.get("limit");
  if (rawLimit !== null) {
    const parsedLimit = Number(rawLimit);
    filter.limit = Math.min(200, Math.max(1, Number.isFinite(parsedLimit) ? Math.trunc(parsedLimit) : 50));
  }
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
