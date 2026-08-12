import { NextRequest, NextResponse } from "next/server";
import { promises as fs } from "fs";
import { CronExpressionParser } from "cron-parser";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { REPORT_TYPES } from "@/lib/report-types";
import { validateReportParams } from "@/lib/report-params";

export const runtime = "nodejs";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
  return NextResponse.json({ job: toRecord(job) });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    return NextResponse.json({ error: "cannot modify running job" }, { status: 400 });
  }

  const body = (await req.json().catch(() => null)) as { cron?: string; params?: unknown } | null;
  if (!body || (body.cron === undefined && body.params === undefined)) {
    return NextResponse.json({ error: "cron or params required" }, { status: 400 });
  }

  const data: any = {};
  if (body.cron !== undefined) {
    if (typeof body.cron !== "string" || body.cron.length === 0 || body.cron.length > 100) {
      return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
    }
    try {
      CronExpressionParser.parse(body.cron);
    } catch {
      return NextResponse.json({ error: "invalid cron expression" }, { status: 400 });
    }
    data.cron = body.cron;
    data.scheduledAt = CronExpressionParser.parse(body.cron).next().toDate();
  }
  if (body.params !== undefined) {
    const type = (job.params as any)?.type;
    if (!type || !REPORT_TYPES.includes(type as any)) {
      return NextResponse.json({ error: "stored params invalid" }, { status: 400 });
    }
    const validated = validateReportParams(type as any, body.params);
    if (!validated.ok) {
      return NextResponse.json({ error: "invalid params", field: validated.field }, { status: 400 });
    }
    if (type === "watchlist_snapshot") {
      const ws = validated.value as { type: "watchlist_snapshot"; ownerUserId?: string };
      if (ws.ownerUserId) {
        const u = await prisma.user.findUnique({ where: { id: parseInt(ws.ownerUserId, 10) } });
        if (!u) return NextResponse.json({ error: "owner not found" }, { status: 400 });
      }
    }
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
    data.params = validated.value;
  }

  const updated = await prisma.collectionJob.update({ where: { id }, data });
  return NextResponse.json({ job: toRecord(updated) });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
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
    return NextResponse.json({ error: "cannot delete running job" }, { status: 400 });
  }

  // 物理删除 artifactPath 文件
  if (job.artifactPath) {
    try {
      await fs.unlink(job.artifactPath);
    } catch {
      // 文件已不存在, 忽略
    }
  }

  await prisma.collectionJob.delete({ where: { id } });
  return NextResponse.json({ deleted: true });
}

function toRecord(row: any) {
  return {
    id: row.id,
    taskName: row.taskName,
    type: (row.params as any)?.type ?? null,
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