import { NextRequest, NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { dataService, ProgressDir } from "@/lib/data-service";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  await requirePermission("job:run");
  const { id } = await params;
  const job = await JobManager.getInstance().getJob(Number(id));
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });
  const dir: ProgressDir =
    job.taskName === "daily" ? "daily" :
    job.taskName === "minute" ? "minute_5m" :
    job.taskName === "adjust_factors" ? "daily" :  // adjust uses stock_list dir? No — there's no _progress for adjust_factors; pass "daily" so the reader at least sees total
    "daily";
  const progress = await dataService.getProgress(dir);
  return NextResponse.json(progress);
}
