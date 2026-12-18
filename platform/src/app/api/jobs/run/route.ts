import { NextRequest, NextResponse } from "next/server";
import { JobManager, TaskName } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

const VALID: TaskName[] = ["stock_list", "daily", "minute", "adjust_factors"];

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("job:run");
  const body = (await req.json().catch(() => ({}))) as { taskName?: TaskName };
  const taskName = body.taskName;
  if (!taskName || !VALID.includes(taskName)) {
    return NextResponse.json({ error: "invalid taskName" }, { status: 400 });
  }
  const job = await JobManager.getInstance().triggerManual(taskName);
  return NextResponse.json({ job });
});
