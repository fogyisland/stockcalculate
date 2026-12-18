import { NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { dataService, type ProgressDir, type ProgressInfo } from "@/lib/data-service";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";
import { TtlCache } from "@/lib/ttl-cache";

export const runtime = "nodejs";

const PROGRESS_TTL_MS = 2_000;
const progressCache = new TtlCache<ProgressInfo>(8);

export const GET = withApiErrorMapping<{ id: string }>(async (_req, { params }) => {
  await requirePermission("job:run");
  const { id: rawId } = await params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }
  const job = await JobManager.getInstance().getJob(id);
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });
  const dir: ProgressDir =
    job.taskName === "daily" ? "daily" :
    job.taskName === "minute" ? "minute_5m" :
    job.taskName === "adjust_factors" ? "daily" :  // adjust uses stock_list dir? No — there's no _progress for adjust_factors; pass "daily" so the reader at least sees total
    "daily";
  // JobsPage polls progress every 3s for each running job; short TTL avoids
  // re-scanning the same _progress.parquet repeatedly.
  const progress = await progressCache.get(dir, PROGRESS_TTL_MS, () =>
    dataService.getProgress(dir),
  );
  return NextResponse.json(progress);
});
