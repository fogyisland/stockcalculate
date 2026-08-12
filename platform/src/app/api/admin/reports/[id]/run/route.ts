import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { JobManager } from "@/lib/job-manager";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

export const POST = apiHandler<{ id: string }>(async (_req, { params }) => {
  await requirePermission("report:config");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (job.status === "running") {
    return NextResponse.json({ error: "already running" }, { status: 400 });
  }

  // 复制 params 到新 job, 触发
  const triggered = await JobManager.getInstance().triggerManual("report", job.params ?? undefined);
  return NextResponse.json({ job: triggered });
});