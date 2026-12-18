import { NextRequest, NextResponse } from "next/server";
import { CronExpressionParser } from "cron-parser";
import type { Prisma } from "@prisma/client";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { REPORT_TYPES } from "@/lib/report-types";
import { validateReportParams } from "@/lib/report-params";
import { apiHandler } from "@/lib/api-error";
import type { ReportType } from "@/types/reports";

export const runtime = "nodejs";

const REPORT_JOB_SELECT = {
  id: true,
  taskName: true,
  status: true,
  trigger: true,
  cron: true,
  params: true,
  artifactPath: true,
  artifactSize: true,
  artifactMime: true,
  error: true,
  scheduledAt: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
} satisfies Prisma.CollectionJobSelect;

type ReportJobRow = Prisma.CollectionJobGetPayload<{ select: typeof REPORT_JOB_SELECT }>;

function readParamsType(params: unknown): ReportType | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const type = (params as Record<string, unknown>).type;
  if (typeof type !== "string") return null;
  return (REPORT_TYPES as readonly string[]).includes(type) ? (type as ReportType) : null;
}

// A row is a legitimate admin-visible report if it has a recognized
// type (in REPORT_TYPES) or is a pre-Phase-11 row whose params were
// written before the type discriminator existed (params == null).
// Phase 11 factor_pipeline rows share taskName="report" but their
// params.type === "factor_pipeline" is not a configurable admin
// report — excluding them here keeps the admin list clean without
// touching the write path or the JobManager behavior.
function isAdminReportType(params: unknown): boolean {
  const t = (params as { type?: string } | null)?.type;
  if (t === undefined || t === null) return true; // legacy Phase 10b row
  return (REPORT_TYPES as readonly string[]).includes(t);
}

export const GET = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const url = new URL(req.url);
  const type = url.searchParams.get("type");
  const rawPage = Number(url.searchParams.get("page") ?? "1");
  const rawLimit = Number(url.searchParams.get("limit") ?? "20");
  const page = Math.max(1, Number.isFinite(rawPage) ? Math.trunc(rawPage) : 1);
  const limit = Math.min(100, Math.max(1, Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 20));

  // MySQL 不支持 Prisma JSON path filter; fetch all then JS-filter by params.type
  const all = await prisma.collectionJob.findMany({
    where: { taskName: "report" },
    orderBy: { id: "desc" },
    select: REPORT_JOB_SELECT,
  });
  const adminVisible = all.filter(j => isAdminReportType(j.params));
  const filtered = type ? adminVisible.filter(j => readParamsType(j.params) === type) : adminVisible;
  const total = filtered.length;
  const skip = (page - 1) * limit;
  const jobs = filtered.slice(skip, skip + limit);

  return NextResponse.json({
    jobs: jobs.map(j => toSummary(j)),
    total,
  });
});

export const POST = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");
  const body = (await req.json().catch(() => null)) as {
    type?: string;
    cron?: string;
    params?: unknown;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "invalid request" }, { status: 400 });
  }

  const type = body.type;
  if (!type || !(REPORT_TYPES as readonly string[]).includes(type)) {
    return NextResponse.json({ error: "unknown report type" }, { status: 400 });
  }
  const reportType = type as ReportType;
  const cron = body.cron;
  if (typeof cron !== "string" || cron.length === 0 || cron.length > 100) {
    return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
  }
  try {
    CronExpressionParser.parse(cron);
  } catch {
    return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
  }

  const validated = validateReportParams(reportType, body.params);
  if (!validated.ok) {
    return NextResponse.json({ error: "invalid params", field: validated.field }, { status: 400 });
  }

  // watchlist_snapshot ownerUserId 必须存在
  if (type === "watchlist_snapshot") {
    const ws = validated.value as { type: "watchlist_snapshot"; ownerUserId?: string };
    if (ws.ownerUserId) {
      const u = await prisma.user.findUnique({ where: { id: parseInt(ws.ownerUserId, 10) } });
      if (!u) {
        return NextResponse.json({ error: "owner not found" }, { status: 400 });
      }
    }
  }

  // market_summary date 必须 <= 今日 (Asia/Shanghai)
  if (type === "market_summary") {
    const ms = validated.value as { type: "market_summary"; date?: string };
    if (ms.date) {
      const tzOffset = 8 * 60;
      const today = new Date(Date.now() + tzOffset * 60_000).toISOString().slice(0, 10);
      if (ms.date > today) {
        return NextResponse.json({ error: "date cannot be in the future" }, { status: 400 });
      }
    }
  }

  const job = await prisma.collectionJob.create({
    data: {
      taskName: "report",
      trigger: "scheduled",
      status: "pending",
      cron,
      scheduledAt: CronExpressionParser.parse(cron).next().toDate(),
      logTail: "",
      params: validated.value as unknown as Prisma.InputJsonValue,
    },
  });

  return NextResponse.json({ job: toRecord(job) }, { status: 201 });
});

function toRecord(row: ReportJobRow) {
  return {
    id: row.id,
    taskName: row.taskName,
    type: readParamsType(row.params),
    status: row.status,
    trigger: row.trigger,
    cron: row.cron,
    params: row.params,
    artifactPath: row.artifactPath,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
    error: row.error,
    scheduledAt: row.scheduledAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

function toSummary(row: ReportJobRow) {
  return { ...toRecord(row), createdBy: null };
}