// Phase 11 cron registrations.
//
// Registers the 8 factor-pipeline jobs at server boot. The platform's
// JobManager (Phase 10c) doesn't have an in-memory cron list — crons
// live as ``collectionjob`` rows with ``trigger='scheduled'`` + ``cron``
// + ``scheduledAt``, and ``tickScheduler()`` picks up due rows every
// 30s. So our job here is: on boot, ensure each of the 8 named crons
// has at least one pending scheduled row. After each run, the existing
// ``rescheduleIfCron()`` hook enqueues the next fire, so this is a
// one-shot idempotent seed per process lifetime.
//
// To stay within GC-11 ("don't modify job-manager.ts core") we route
// factor-pipeline work through the existing ``taskName === "report"``
// path and discriminate via ``params.type === "factor_pipeline"`` in
// ``buildCommand``. That keeps the public API unchanged: existing
// stock_research / screener_result / watchlist_snapshot / market_summary
// jobs continue to spawn ``generate_report.py`` exactly as before.
//
// Idempotency: a single process may call ``ensureFactorCrons()`` more
// than once (HMR + Next.js boot). We check for an existing pending
// scheduled row per (taskName, cron) pair before inserting.

import { CronExpressionParser } from "cron-parser";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const FACTOR_PIPELINE_TASK = "report";
export const FACTOR_PIPELINE_TYPE = "factor_pipeline";

interface FactorJobSpec {
  name: string;            // human-readable, written into params for log readability
  pipelineCmd: string;     // subcommand passed to python -m factor_pipeline __main__
  cron: string;            // standard 5-field cron expression
}

const JOBS: FactorJobSpec[] = [
  // Mon-Fri 16:00 — announcement ingest before market-sentiment sweep
  { name: "factor_ingest_announcements",  pipelineCmd: "ingest_announcements",  cron: "0 16 * * 1-5" },
  // Mon-Fri 16:30 — full daily ingest + guba scrape
  { name: "factor_ingest_daily",          pipelineCmd: "ingest_daily",          cron: "30 16 * * 1-5" },
  // Mon-Fri 16:45 — factor computation (must follow ingest)
  { name: "factor_compute_daily",         pipelineCmd: "compute",               cron: "45 16 * * 1-5" },
  // Mon-Fri 17:00 — daily inference (must follow compute)
  { name: "factor_predict_daily",         pipelineCmd: "predict",               cron: "0 17 * * 1-5" },
  // Sun 10:00 — universe refresh (week start)
  { name: "factor_refresh_universe",      pipelineCmd: "refresh_universe",      cron: "0 10 * * 0" },
  // Sun 10:30 — weekly full retrain (must follow universe)
  { name: "factor_retrain_weekly",        pipelineCmd: "retrain",               cron: "30 10 * * 0" },
  // Sun 12:00 — backtest the freshly-trained model
  { name: "factor_backtest_weekly",       pipelineCmd: "backtest",              cron: "0 12 * * 0" },
  // Mon 09:00 — refresh the regulatory monitor list (CSRC announcements)
  { name: "factor_ingest_monitor_list",   pipelineCmd: "ingest_monitor",        cron: "0 9 * * 1" },
];

function readPipelineCmd(params: unknown): string | null {
  if (!params || typeof params !== "object" || Array.isArray(params)) return null;
  const cmd = (params as Record<string, unknown>).pipelineCmd;
  return typeof cmd === "string" ? cmd : null;
}

/**
 * Idempotently seed the 8 cron rows. Safe to call from
 * instrumentation.ts — it skips already-pending rows.
 *
 * Returns the names of jobs that were newly created this call
 * (for boot-log visibility).
 */
export async function ensureFactorCrons(): Promise<string[]> {
  // MySQL doesn't support Prisma JSON path filter (see Phase 10b T4
  // comment in ``app/api/admin/reports/route.ts``), so the dedup
  // check loads all pending scheduled rows for our taskName + cron
  // and filters in JS. The set is small (8 rows), so the extra
  // fetch is negligible.
  //
  // Include "running" in the dedup: during a job's lifecycle
  // (pending -> running -> done|failed) there is no "pending" row
  // for that pipelineCmd. A server boot during that window would
  // otherwise seed a second row, and since the running job reschedules
  // its own successor on close, the duplication is self-perpetuating
  // (factor_ingest_daily is the worst offender — full guba scrape
  // over the universe takes minutes). A done|failed row is always
  // accompanied by its rescheduled successor, so those two states
  // do not need to participate in dedup.
  const existingPending = await prisma.collectionJob.findMany({
    where: {
      taskName: FACTOR_PIPELINE_TASK,
      trigger: "scheduled",
      status: { in: ["pending", "running"] },
    },
    select: { cron: true, params: true },
  });
  const pendingByCron = new Map<string, Set<string>>();
  for (const row of existingPending) {
    const cmd = readPipelineCmd(row.params);
    if (!cmd) continue;
    if (!row.cron) continue;
    if (!pendingByCron.has(row.cron)) {
      pendingByCron.set(row.cron, new Set());
    }
    pendingByCron.get(row.cron)!.add(cmd);
  }

  const created: string[] = [];
  for (const job of JOBS) {
    // CronExpressionParser throws on invalid expressions; let the error
    // propagate so a typo is caught at boot, not silently misfired.
    const next = CronExpressionParser.parse(job.cron).next().toDate();

    const pending = pendingByCron.get(job.cron);
    if (pending?.has(job.pipelineCmd)) continue;

    await prisma.collectionJob.create({
      data: {
        taskName: FACTOR_PIPELINE_TASK,
        trigger: "scheduled",
        status: "pending",
        cron: job.cron,
        scheduledAt: next,
        logTail: "",
        params: {
          type: FACTOR_PIPELINE_TYPE,
          name: job.name,
          pipelineCmd: job.pipelineCmd,
        } as Prisma.InputJsonValue,
      },
    });
    created.push(job.name);
  }
  return created;
}

export const FACTOR_JOB_SPECS = JOBS;