import { NextRequest, NextResponse } from "next/server";
import type { Prisma } from "@prisma/client";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { apiHandler } from "@/lib/api-error";
import { REPORT_TYPES } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

export const runtime = "nodejs";

// A row is user-facing if it has a recognized type (in REPORT_TYPES) or
// is a pre-Phase-11 row whose params were written before the type
// discriminator existed (params == null). Phase 11 factor_pipeline
// rows are routed through taskName="report" but their params.type
// === "factor_pipeline" is not a user report — excluding them here
// keeps the list clean without touching the write path or the
// JobManager behavior.
function isUserReportType(params: unknown): boolean {
  const t = (params as { type?: string } | null)?.type;
  if (t === undefined || t === null) return true; // legacy Phase 10b row
  return (REPORT_TYPES as readonly string[]).includes(t);
}

function readParamsType(params: unknown): ReportType | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const type = (params as Record<string, unknown>).type;
  if (typeof type !== "string") return null;
  return (REPORT_TYPES as readonly string[]).includes(type) ? (type as ReportType) : null;
}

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
  const userVisible = all.filter(j => isUserReportType(j.params));
  const filtered = type ? userVisible.filter(j => readParamsType(j.params) === type) : userVisible;
  const total = filtered.length;
  const jobs = filtered.slice(skip, skip + limit);

  return NextResponse.json({
    reports: jobs.map(toSummary),
    total,
  });
});

function toSummary(row: Prisma.CollectionJobGetPayload<object>) {
  return {
    id: row.id,
    type: readParamsType(row.params),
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
