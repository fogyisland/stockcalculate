import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = apiHandler<{ id: string }>(async (_req, { params }) => {
  await requirePermission("report:export");
  const { id: idStr } = await params;
  const id = parseInt(idStr, 10);
  if (!Number.isFinite(id)) {
    return NextResponse.json({ error: "invalid id" }, { status: 400 });
  }

  const job = await prisma.collectionJob.findUnique({ where: { id } });
  if (!job || job.taskName !== "report" || job.status !== "done") {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  return NextResponse.json({
    report: {
      id: job.id,
      type: (job.params as any)?.type ?? null,
      status: job.status,
      cron: job.cron,
      artifactSize: job.artifactSize,
      artifactMime: job.artifactMime,
      error: job.error,
      startedAt: job.startedAt?.toISOString() ?? null,
      finishedAt: job.finishedAt?.toISOString() ?? null,
      createdAt: job.createdAt.toISOString(),
    },
  });
});
