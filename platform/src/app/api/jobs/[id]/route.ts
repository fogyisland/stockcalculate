import { NextResponse } from "next/server";
import { JobManager } from "@/lib/job-manager";
import { requirePermission } from "@/lib/auth";
import { withApiErrorMapping } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = withApiErrorMapping<{ id: string }>(async (_req, { params }) => {
  await requirePermission("job:run");
  const { id } = await params;
  const job = await JobManager.getInstance().getJob(Number(id));
  if (!job) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ job });
});
