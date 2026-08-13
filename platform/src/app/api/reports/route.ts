import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";

export const runtime = "nodejs";

export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:export");
  const url = new URL(req.url);
  const type = url.searchParams.get("type");
  const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10));
  const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") ?? "20", 10)));
  const skip = (page - 1) * limit;

  // MySQL 不支持 Prisma JSON path filter; fetch all then JS-filter by params.type
  const all = await prisma.collectionJob.findMany({
    where: { taskName: "report", status: "done" },
    orderBy: { id: "desc" },
  });
  const filtered = type ? all.filter(j => (j.params as any)?.type === type) : all;
  const total = filtered.length;
  const jobs = filtered.slice(skip, skip + limit);

  return NextResponse.json({
    reports: jobs.map(toSummary),
    total,
  });
});

function toSummary(row: any) {
  return {
    id: row.id,
    type: (row.params as any)?.type ?? null,
    status: row.status,
    cron: row.cron,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
    error: row.error,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
