import { NextRequest, NextResponse } from "next/server";
import { CronExpressionParser } from "cron-parser";
import { JobManager, TaskName } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

const VALID: TaskName[] = ["stock_list", "daily", "minute", "adjust_factors"];

export const POST = withApiErrorMapping(async (req: NextRequest) => {
  await requirePermission("job:run");
  const body = (await req.json().catch(() => ({}))) as { taskName?: TaskName; cron?: string };
  const { taskName, cron } = body;
  if (!taskName || !VALID.includes(taskName) || typeof cron !== "string") {
    return NextResponse.json({ error: "invalid taskName" }, { status: 400 });
  }
  try {
    CronExpressionParser.parse(cron);
  } catch (err) {
    return NextResponse.json({ error: `invalid cron: ${(err as Error).message}` }, { status: 400 });
  }
  const job = await JobManager.getInstance().scheduleCron(taskName, cron);
  return NextResponse.json({ job });
});
