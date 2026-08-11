import { NextRequest, NextResponse } from "next/server";
import { JobManager, TaskName } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";

export const runtime = "nodejs";

const VALID: TaskName[] = ["stock_list", "daily", "minute", "adjust_factors"];

export async function POST(req: NextRequest) {
  await requirePermission("job:run");
  const { taskName } = await req.json();
  if (!VALID.includes(taskName)) {
    return NextResponse.json({ error: "invalid taskName" }, { status: 400 });
  }
  const job = await JobManager.getInstance().triggerManual(taskName);
  return NextResponse.json({ job });
}
