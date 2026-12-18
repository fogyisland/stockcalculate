// Node-only module. Any Node built-in imported here must also be listed in
// next.config.mjs webpack externals, or instrumentation.ts's dynamic import of
// this file breaks compilation of every route.
import { spawn, ChildProcess } from "child_process";
import path from "path";
import { promises as fs } from "fs";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { NotFoundError } from "@/lib/api-error";
import { CronExpressionParser } from "cron-parser";
import { resolvePythonBin, withNetworkProxyEnv } from "./network-settings-store";
import { APP_ROOT } from "./app-paths";
import { requestScreenerSnapshotRefresh } from "./screener-snapshot-signal";
import { readIndexedLogPage } from "./tail-log";
// cron-parser v5 is CommonJS: the module's default export is the whole
// namespace object, so `cronParser.parse(...)` is undefined. The static
// `parse` lives on the `CronExpressionParser` class — use the named import.
// Returns a CronExpression; call `.next().toDate()` for the next fire time.

export type TaskName = "stock_list" | "daily" | "minute" | "adjust_factors" | "report";
export type JobStatus = "pending" | "running" | "done" | "failed";
export type TriggerKind = "manual" | "scheduled";
type CronExpression = string;

export interface JobRecord {
  id: number;
  taskName: TaskName;
  status: JobStatus;
  trigger: TriggerKind;
  cron: string | null;
  scheduledAt: Date | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  total: number;
  done: number;
  failed: number;
  error: string | null;
  logTail: string;
  createdAt: Date;
  params: unknown | null;
  artifactPath: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
}

const REPO_ROOT = APP_ROOT;
const LOG_TAIL_MAX = 200;
const STALE_MINUTES = 30;
// ``error`` is VARCHAR(191) on MySQL (Prisma default for String? — see
// schema.prisma:92). Unbounded log tails (pymysql OperationalError,
// akshare HTTPError, long pandas messages) blow past 191 chars and,
// under MySQL 5.7 STRICT_TRANS_TABLES, raise error 1406 on the
// collectionJob update. That throws inside the ``proc.on("close")``
// handler, leaving the row stuck at status='running' and the cron
// queue stalled. Bound the field at the source; widening the column
// would be a schema change.
const MAX_ERR_LEN = 180;
function truncateErr(msg: string): string {
  return msg.length > MAX_ERR_LEN ? msg.slice(0, MAX_ERR_LEN - 1) + "…" : msg;
}

interface Internal {
  currentProc: ChildProcess | null;
  currentJobId: number | null;
  startingJob: boolean;
  pendingQueue: number[];
  logBuffers: Map<number, string[]>;
}

interface JobManagerGlobals {
  instance: JobManager | null;
  started: boolean;
  state: Internal | null;
}

const G = globalThis as unknown as { __jobManager?: JobManagerGlobals };

function toJsonInput(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === undefined || value === null) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

export class JobManager {
  private state: Internal;

  private constructor() {
    this.state = {
      currentProc: null,
      currentJobId: null,
      startingJob: false,
      pendingQueue: [],
      logBuffers: new Map(),
    };
  }

  static getInstance(): JobManager {
    if (!G.__jobManager) {
      G.__jobManager = { instance: null, started: false, state: null };
    }
    if (!G.__jobManager.instance) {
      const jm = new JobManager();
      G.__jobManager.instance = jm;
      if (G.__jobManager.state) {
        jm.state = G.__jobManager.state;
      }
    }
    return G.__jobManager.instance;
  }

  async start(): Promise<void> {
    if (G.__jobManager?.started) return;
    if (G.__jobManager) G.__jobManager.started = true;

    const cutoff = new Date(Date.now() - STALE_MINUTES * 60 * 1000);
    await prisma.collectionJob.updateMany({
      where: { status: "running", startedAt: { lt: cutoff } },
      data: { status: "failed", error: "stale recovery", finishedAt: new Date() },
    });

    const interval = setInterval(() => { void this.tickScheduler(); }, 30_000);
    interval.unref();

    await this.runNext();
  }

  async triggerManual(taskName: TaskName, params?: unknown): Promise<JobRecord> {
    const job = await prisma.collectionJob.create({
      data: {
        taskName,
        status: "pending",
        trigger: "manual",
        scheduledAt: new Date(),
        logTail: "",
        params: toJsonInput(params),
      },
    });
    const rec = toRecord(job);
    this.enqueue(rec.id);
    await this.runNext();
    return rec;
  }

  async listJobs(filter?: { taskName?: TaskName; status?: JobStatus; trigger?: TriggerKind; limit?: number }): Promise<JobRecord[]> {
    const jobs = await prisma.collectionJob.findMany({
      where: {
        taskName: filter?.taskName,
        status: filter?.status,
        trigger: filter?.trigger,
      },
      orderBy: { id: "desc" },
      take: filter?.limit ?? 50,
      select: JOB_SUMMARY_SELECT,
    });
    return jobs.map((row) => toSummaryRecord(row));
  }

  async getJob(id: number): Promise<JobRecord | null> {
    const job = await prisma.collectionJob.findUnique({ where: { id } });
    return job ? toRecord(job) : null;
  }

  async getLogs(id: number, offset: number, limit: number): Promise<{ lines: string[]; total: number }> {
    const job = await prisma.collectionJob.findUnique({ where: { id } });
    if (!job) return { lines: [], total: 0 };
    const dir = logDirFor(job.taskName as TaskName);
    const file = path.join(REPO_ROOT, "data", dir, "_download.log");
    return readIndexedLogPage(file, offset, limit);
  }

  async scheduleCron(taskName: TaskName, cron: CronExpression, params?: unknown): Promise<JobRecord> {
    const next = CronExpressionParser.parse(cron).next().toDate();
    const job = await prisma.collectionJob.create({
      data: {
        taskName,
        status: "pending",
        trigger: "scheduled",
        cron,
        scheduledAt: next,
        logTail: "",
        params: toJsonInput(params),
      },
    });
    return toRecord(job);
  }

  async cancelSchedule(id: number): Promise<void> {
    const res = await prisma.collectionJob.deleteMany({
      where: { id, trigger: "scheduled", status: "pending" },
    });
    if (res.count === 0) {
      throw new NotFoundError("scheduled job not found");
    }
  }

  private async tickScheduler(): Promise<void> {
    try {
      const now = new Date();
      const due = await prisma.collectionJob.findMany({
        where: {
          status: "pending",
          trigger: "scheduled",
          scheduledAt: { lte: now },
        },
      });
      for (const job of due) {
        this.enqueue(job.id);
      }
      await this.runNext();
    } catch (err) {
      console.error("tickScheduler error:", err);
    }
  }

  private async rescheduleIfCron(
    taskName: TaskName,
    originalTrigger?: TriggerKind,
    originalCron?: string | null,
    originalParams?: unknown,
  ): Promise<void> {
    if (originalTrigger !== "scheduled" || !originalCron) return;
    try {
      const next = CronExpressionParser.parse(originalCron).next().toDate();
      // Phase 11: carry ``params`` forward so rescheduled factor_pipeline
      // rows keep their ``params.type === "factor_pipeline"`` /
      // ``params.pipelineCmd`` discriminator. Without this the next run
      // would fall through the report branch and spawn
      // ``generate_report.py`` with no params — silent breakage.
      const data: Prisma.CollectionJobCreateInput = {
        taskName,
        status: "pending",
        trigger: "scheduled",
        cron: originalCron,
        scheduledAt: next,
        logTail: "",
      };
      if (originalParams !== undefined && originalParams !== null) {
        data.params = toJsonInput(originalParams);
      }
      await prisma.collectionJob.create({ data });
    } catch (err) {
      console.error(`failed to reschedule cron ${originalCron}:`, err);
    }
  }

  private enqueue(jobId: number): void {
    if (!this.state.pendingQueue.includes(jobId)) {
      this.state.pendingQueue.push(jobId);
    }
  }

  private async runNext(): Promise<void> {
    if (this.state.currentProc || this.state.startingJob) return;
    this.state.startingJob = true;
    try {
      const nextId = this.state.pendingQueue.shift();
      if (nextId === undefined) return;

      const job = await prisma.collectionJob.findUnique({ where: { id: nextId } });
      if (!job || job.status !== "pending") {
        this.state.startingJob = false;
        await this.runNext();
        return;
      }

      this.state.currentJobId = nextId;
      this.state.logBuffers.set(nextId, []);
      await this.runOne(
        nextId,
        job.taskName as TaskName,
        job.trigger as TriggerKind,
        job.cron,
        job.params,
      );
    } finally {
      this.state.startingJob = false;
    }
  }

  private async runOne(
    jobId: number,
    taskName: TaskName,
    originalTrigger?: TriggerKind,
    originalCron?: string | null,
    originalParams?: unknown,
  ): Promise<void> {
    const startedAt = new Date();
    await prisma.collectionJob.update({
      where: { id: jobId },
      data: { status: "running", startedAt },
    });

    const { cmd, args } = buildCommand(taskName, { jobId, params: originalParams });
    // Phase 11: the factor_pipeline Python entry point lives under
    // scripts/ and is invoked via ``python -m factor_pipeline``; for
    // that import to resolve we must put ``scripts/`` on PYTHONPATH.
    // Other scripts (generate_report.py, batch_fetch_adjust_factors.py,
    // download_*.py) are resolved relative to the spawn cwd, which is
    // pinned to REPO_ROOT (the app root) below -- so the extra PYTHONPATH
    // entry is harmless.
    // Re-read the platform-wide proxy per spawn so admin changes apply to the
    // next job without restarting the Node server. Report jobs follow the
    // "report" scope toggle; all other collection jobs follow "collection".
    const scopeKey = taskName === "report" ? "report" : "collection";
    const env = await withNetworkProxyEnv(
      {
        ...process.env,
        PYTHONPATH: path.join(REPO_ROOT, "scripts"),
        // Force UTF-8 for the child's stdout/stderr. On Windows Python
        // defaults to the ANSI code page (cp936), so Chinese log lines and
        // error messages are emitted as cp936 bytes and render as mojibake
        // once Node decodes the stream as UTF-8.
        PYTHONIOENCODING: "utf-8",
        PYTHONUTF8: "1",
      },
      scopeKey,
    );
    const proc = spawn(cmd, args, { cwd: REPO_ROOT, env, windowsHide: true });
    this.state.currentProc = proc;

    const buf = this.state.logBuffers.get(jobId) ?? [];

    proc.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      for (const line of text.split(/\r?\n/)) {
        if (line.length === 0) continue;
        buf.push(line);
        if (buf.length > LOG_TAIL_MAX) buf.shift();
      }
    });

    proc.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf-8");
      for (const line of text.split(/\r?\n/)) {
        if (line.length === 0) continue;
        buf.push(`[err] ${line}`);
        if (buf.length > LOG_TAIL_MAX) buf.shift();
      }
    });

    proc.on("close", async (code) => {
      this.state.currentProc = null;
      this.state.currentJobId = null;
      this.state.logBuffers.delete(jobId);
      const finishedAt = new Date();

      // ARTIFACT_PATH 解析 (仅 taskName=report 关心)
      let artifactPath: string | null = null;
      let artifactSize: number | null = null;
      let artifactMime: string | null = null;
      const allLog = buf.join("\n");
      if (taskName === "report") {
        const m = allLog.match(/ARTIFACT_PATH=([^\s]+)/m);
        if (m) {
          artifactPath = m[1];
          try {
            const stat = await fs.stat(artifactPath);
            artifactSize = stat.size;
            const ext = path.extname(artifactPath).slice(1).toLowerCase();
            artifactMime = ext === "pdf" ? "application/pdf"
                         : ext === "xlsx" ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                         : "text/csv; charset=utf-8";
          } catch {
            // artifactPath 文件不存在 → 视为部分失败
          }
        }
      }

      // Phase 11: factor_pipeline cron rows are routed through the
      // ``report`` taskName but they don't produce an artifact file
      // in v1; they signal success via ``STATUS=ok`` on stdout and a
      // zero exit code. ``originalParams`` carries the discriminator
      // (``params.type === "factor_pipeline"``) so we can relax the
      // "must have artifactPath" rule for them while keeping the
      // existing semantics for stock_research / screener_result /
      // watchlist_snapshot / market_summary unchanged.
      const paramsObj = (originalParams ?? {}) as {
        type?: string;
        pipelineCmd?: string;
        runId?: string;
      };
      const isFactorPipeline = paramsObj.type === "factor_pipeline";
      const isFactorAnalysis = isFactorPipeline && paramsObj.pipelineCmd === "factor_analysis";
      const ok = code === 0 && (taskName !== "report" || artifactPath !== null || isFactorPipeline);
      // Build a useful error string for failed runs: prefer the last
      // stderr line over the generic "ARTIFACT_PATH not emitted" so
      // misconfigured factor_pipeline jobs surface their actual cause.
      let errMsg: string;
      if (ok) {
        errMsg = "";
      } else if (artifactPath === null && taskName === "report" && !isFactorPipeline) {
        errMsg = "ARTIFACT_PATH not emitted";
      } else {
        // Pull the last non-empty stderr/stdout line so the operator
        // sees WHY the script failed instead of just the exit code.
        // stderr wins over stdout: Python block-buffers stdout when it
        // is piped, so the stdout tail is flushed *after* the traceback
        // and would otherwise mask the real cause.
        const logLines = allLog
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0);
        const stderrLines = logLines
          .filter((l) => l.startsWith("[err]"))
          .map((l) => l.replace(/^\[err\]\s*/, ""));
        const stdoutLines = logLines.filter((l) => !l.startsWith("[err]"));
        const tail =
          stderrLines.length > 0
            ? stderrLines[stderrLines.length - 1]
            : stdoutLines[stdoutLines.length - 1];
        errMsg = tail ? `exit ${code}: ${tail}` : `exit ${code}`;
        // Bound for VARCHAR(191) — see MAX_ERR_LEN comment above.
        errMsg = truncateErr(errMsg);
      }
      try {
        await prisma.collectionJob.update({
          where: { id: jobId },
          data: {
            status: ok ? "done" : "failed",
            finishedAt,
            logTail: allLog.slice(-8000),
            error: ok ? null : errMsg,
            artifactPath,
            artifactSize,
            artifactMime,
          },
        });

        if (taskName === "daily") {
          void requestScreenerSnapshotRefresh(
            `daily job #${jobId} ${ok ? "done" : "failed"}`,
          ).catch((err) => {
            console.warn(
              `[job-manager] failed to request screener snapshot refresh after job #${jobId}:`,
              err,
            );
          });
        }

        if (ok && isFactorAnalysis && paramsObj.runId) {
          try {
            const jsonLine = allLog
              .split(/\r?\n/)
              .map(l => l.replace(/^\[err\]\s*/, "").trim())
              .reverse()
              .find(l => l.startsWith("{"));
            if (jsonLine) {
              JSON.parse(jsonLine); // validate
              await prisma.factorAnalysisRun.update({
                where: { runId: paramsObj.runId },
                data: {
                  status: "done",
                  resultsJson: jsonLine,
                  finishedAt,
                },
              });
            } else {
              await prisma.factorAnalysisRun.update({
                where: { runId: paramsObj.runId },
                data: {
                  status: "failed",
                  error: truncateErr("factor_analysis stdout missing JSON payload"),
                  finishedAt,
                },
              });
            }
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            await prisma.factorAnalysisRun.update({
              where: { runId: paramsObj.runId },
              data: {
                status: "failed",
                error: truncateErr(`factor_analysis JSON parse failed: ${msg}`),
                finishedAt,
              },
            });
          }
        } else if (!ok && isFactorAnalysis && paramsObj.runId) {
          await prisma.factorAnalysisRun.update({
            where: { runId: paramsObj.runId },
            data: {
              status: "failed",
              error: errMsg || null,
              finishedAt,
            },
          });
        }
      } catch (err) {
        console.error(`[job-manager] post-close DB update failed for job #${jobId}:`, err);
      } finally {
        await this.rescheduleIfCron(taskName, originalTrigger, originalCron, originalParams);
        await this.runNext();
      }
    });

    proc.on("error", async (err) => {
      this.state.currentProc = null;
      this.state.currentJobId = null;
      this.state.logBuffers.delete(jobId);
      await prisma.collectionJob.update({
        where: { id: jobId },
        data: {
          status: "failed",
          finishedAt: new Date(),
          logTail: buf.join("\n").slice(-8000),
          error: truncateErr(`spawn failed: ${err.message}`),
        },
      });
      await this.rescheduleIfCron(taskName, originalTrigger, originalCron, originalParams);
      await this.runNext();
    });
  }
}

function toRecord(row: Prisma.CollectionJobGetPayload<object>): JobRecord {
  return {
    id: row.id,
    taskName: row.taskName as TaskName,
    status: row.status as JobStatus,
    trigger: row.trigger as TriggerKind,
    cron: row.cron,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    total: row.total,
    done: row.done,
    failed: row.failed,
    error: row.error,
    logTail: row.logTail ?? "",
    createdAt: row.createdAt,
    params: row.params,
    artifactPath: row.artifactPath,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
  };
}

/** Summary fields for list views: excludes the heavy `logTail` TEXT column. */
const JOB_SUMMARY_SELECT = {
  id: true,
  taskName: true,
  status: true,
  trigger: true,
  cron: true,
  scheduledAt: true,
  startedAt: true,
  finishedAt: true,
  total: true,
  done: true,
  failed: true,
  error: true,
  createdAt: true,
  params: true,
  artifactPath: true,
  artifactSize: true,
  artifactMime: true,
} satisfies Prisma.CollectionJobSelect;

function toSummaryRecord(
  row: Prisma.CollectionJobGetPayload<{ select: typeof JOB_SUMMARY_SELECT }>,
): JobRecord {
  return {
    id: row.id,
    taskName: row.taskName as TaskName,
    status: row.status as JobStatus,
    trigger: row.trigger as TriggerKind,
    cron: row.cron,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    total: row.total,
    done: row.done,
    failed: row.failed,
    error: row.error,
    logTail: "",
    createdAt: row.createdAt,
    params: row.params,
    artifactPath: row.artifactPath,
    artifactSize: row.artifactSize,
    artifactMime: row.artifactMime,
  };
}

function logDirFor(taskName: TaskName): string {
  if (taskName === "stock_list") return "";
  if (taskName === "daily") return "daily";
  if (taskName === "minute") return "minute_5m";
  if (taskName === "adjust_factors") return "adjust_factors";
  if (taskName === "report") return "reports";
  return "daily";
}

// Phase 11: discriminate the cron-scheduled factor-pipeline jobs from
// user-scheduled report jobs. Both share ``taskName === "report"`` so
// we route them through the existing cron/queue pipeline, but they
// invoke a different Python script. The discriminator lives in
// ``params.type`` and is set by ``ensureFactorCrons()``.
const FACTOR_PIPELINE_TYPE = "factor_pipeline";

function buildCommand(
  taskName: TaskName,
  ctx?: { jobId?: number; params?: unknown },
): { cmd: string; args: string[] } {
  if (taskName === "report") {
    if (ctx?.jobId === undefined) {
      throw new Error("buildCommand('report') requires ctx.jobId");
    }
    const json = JSON.stringify(ctx.params ?? {});
    const paramsObj = (ctx.params ?? {}) as { type?: string; pipelineCmd?: string };
    if (paramsObj.type === FACTOR_PIPELINE_TYPE) {
      // Phase 11 + Phase 7 factor-pipeline work. The actual subcommand is
      // in params.pipelineCmd. ``PYTHONPATH=scripts`` is set by the
      // ``python -m`` resolution so ``factor_pipeline.__main__`` is
      // importable. Phase 7's ``factor_analysis`` subcommand accepts
      // --date / --lookback; pass them only when present so existing
      // Phase 11 cron rows are unaffected.
      const fp = paramsObj as {
        pipelineCmd?: string;
        endDate?: string;
        lookback?: number;
        trainEnd?: string;
        trainStart?: string;
        startDate?: string;
        strategy?: string;
        modelVersion?: string;
        userId?: number;
      };
      const args: string[] = ["-u", "-m", "factor_pipeline", fp.pipelineCmd ?? ""];
      if (fp.pipelineCmd === "factor_analysis") {
        if (fp.endDate) args.push("--date", fp.endDate);
        if (typeof fp.lookback === "number") args.push("--lookback", String(fp.lookback));
      }
      if (fp.pipelineCmd === "retrain") {
        // Optional training window. The pipeline needs factor coverage on
        // at least ~60 trading days for the rolling z-score, so an
        // operator may target a window instead of the default 365-day
        // look-back ending today.
        if (fp.trainEnd) args.push("--train-end", fp.trainEnd);
        if (fp.trainStart) args.push("--train-start", fp.trainStart);
      }
      if (fp.pipelineCmd === "backtest") {
        if (fp.startDate) args.push("--start-date", fp.startDate);
        if (fp.endDate) args.push("--end-date", fp.endDate);
        if (fp.strategy) args.push("--strategy", fp.strategy);
        if (fp.modelVersion) args.push("--model-version", fp.modelVersion);
        if (typeof fp.userId === "number") args.push("--user-id", String(fp.userId));
      }
      return { cmd: resolvePythonBin(), args };
    }
    return {
      cmd: resolvePythonBin(),
      args: [
        path.join(REPO_ROOT, "scripts", "generate_report.py"),
        "--job-id", String(ctx.jobId),
        "--params", json,
      ],
    };
  }
  if (taskName === "adjust_factors") {
    // Batch driver: no args = process every stock that has a daily parquet.
    // The single-stock scripts/fetch_adjust_factors.py requires --code and
    // cannot be invoked from here.
    return { cmd: resolvePythonBin(), args: ["scripts/batch_fetch_adjust_factors.py"] };
  }
  const scriptMap: Record<Exclude<TaskName, "adjust_factors" | "report">, string> = {
    stock_list: "download_stock_list.py",
    daily: "download_daily.py",
    minute: "download_minute.py",
  };
  return { cmd: resolvePythonBin(), args: [scriptMap[taskName]] };
}