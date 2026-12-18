import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { JobManager } from "@/lib/job-manager";
import { apiHandler, BadRequestError } from "@/lib/api-error";

export const runtime = "nodejs";

// Phase 11 T8 — Step 7: manual trigger for ``factor_pipeline retrain``.
//
// Goes through JobManager.triggerManual (NOT a direct spawn) so:
//   * a CollectionJob row is created (visible in /api/jobs + /api/reports)
//   * the existing concurrency guard (``currentProc``) is respected
//   * stdout/stderr land in ``logTail`` (visible via /api/reports/{id}/logs)
//   * HTTP status is 201 with the jobId, matching the Phase 10b contract.
//
// The ``pipelineCmd`` discriminator in params is what
// ``JobManager.buildCommand`` reads to pick
// ``python -m factor_pipeline retrain`` vs the stock_research /
// screener_result paths. See platform/src/lib/job-manager.ts:438-465
// and platform/src/lib/factor-jobs.ts:25-52.
//
// Optional body: ``{"trainEnd": "20261215", "trainStart": "20260101"}``
// (YYYYMMDD or YYYY-MM-DD). The rolling 60d z-score needs factor coverage
// on ~60 trading days, so an explicit window lets an operator retrain
// against the range that actually has data instead of the default
// 365-day look-back ending today.
const DATE_RE = /^\d{4}-?\d{2}-?\d{2}$/;

function parseValidYmdMs(raw: string): number {
  if (!DATE_RE.test(raw)) return Number.NaN;
  const compact = raw.replace(/-/g, "");
  const y = Number(compact.slice(0, 4));
  const m = Number(compact.slice(4, 6));
  const d = Number(compact.slice(6, 8));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return Number.NaN;
  }
  return dt.getTime();
}

export const POST = apiHandler(async (req: NextRequest) => {
  await requirePermission("report:config");

  const body = (await req.json().catch(() => null)) as unknown;
  let trainEnd: string | undefined;
  let trainStart: string | undefined;
  let startMs = Number.NaN;
  let endMs = Number.NaN;
  if (body && typeof body === "object" && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;
    if (record.trainEnd !== undefined && record.trainEnd !== null) {
      if (typeof record.trainEnd !== "string") {
        throw new BadRequestError("invalid trainEnd");
      }
      const trimmed = record.trainEnd.trim();
      endMs = parseValidYmdMs(trimmed);
      if (Number.isNaN(endMs)) throw new BadRequestError("invalid trainEnd");
      trainEnd = trimmed;
    }
    if (record.trainStart !== undefined && record.trainStart !== null) {
      if (typeof record.trainStart !== "string") {
        throw new BadRequestError("invalid trainStart");
      }
      const trimmed = record.trainStart.trim();
      startMs = parseValidYmdMs(trimmed);
      if (Number.isNaN(startMs)) throw new BadRequestError("invalid trainStart");
      trainStart = trimmed;
    }
    if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs < startMs) {
      throw new BadRequestError("trainEnd must be on or after trainStart");
    }
  }

  const job = await JobManager.getInstance().triggerManual("report", {
    type: "factor_pipeline",
    pipelineCmd: "retrain",
    ...(trainEnd ? { trainEnd } : {}),
    ...(trainStart ? { trainStart } : {}),
  });
  return NextResponse.json({ job }, { status: 201 });
});