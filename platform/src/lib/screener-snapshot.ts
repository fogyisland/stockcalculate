/**
 * Materialized screener snapshot.
 *
 * The daily parquet store is one file per stock (~4.6k files, >1 GB). Aggregating
 * it on every screener request takes ~28 seconds and blocks the shared DuckDB
 * connection. This module pre-computes one small parquet (~5k rows) with the
 * latest bar plus the 20-day window metrics, using a dedicated DuckDB instance
 * so a refresh never blocks request queries.
 *
 * Lifecycle:
 *   - Readers resolve the current snapshot via `data/derived/screener_snapshot.json`
 *     and fall back to the legacy full-scan SQL when no snapshot exists yet.
 *   - A snapshot older than `SNAPSHOT_TTL_MS` triggers a single-flight background
 *     refresh (stale-while-revalidate). Daily job completion forces a refresh.
 *   - Refresh writes a new versioned parquet file first, then swaps the meta
 *     file atomically, then removes older snapshots — readers never see a
 *     half-written file.
 */
import { promises as fs } from "fs";
import path from "path";
import { DuckDBInstance } from "@duckdb/node-api";
import { SCREENER_SNAPSHOT_SIGNAL_PATH } from "./screener-snapshot-signal";

const REPO_ROOT = path.resolve(process.cwd(), "..");
const DATA_DIR = path.join(REPO_ROOT, "data");
const DAILY_DIR = path.join(DATA_DIR, "daily");
const DERIVED_DIR = path.join(DATA_DIR, "derived");
const META_PATH = path.join(DERIVED_DIR, "screener_snapshot.json");
const META_TMP_PREFIX = "screener_snapshot.json.tmp-";
const SNAPSHOT_PREFIX = "screener_snapshot_";
const SNAPSHOT_FILE_RE = /^screener_snapshot_[A-Za-z0-9_-]+\.parquet$/;

/** Background refresh threshold; daily job completion also forces a refresh. */
export const SNAPSHOT_TTL_MS = 15 * 60 * 1000;
/** Minimum gap between automatic retries after a failed build. */
const RETRY_BACKOFF_MS = 60 * 1000;
const DEFAULT_BUILDER_THREADS = 4;
/** Same shape as DataService's main-connection limit; kept local to avoid a
 *  circular import (data-service imports this module). */
const MEMORY_LIMIT_RE = /^\d+(\.\d+)?\s*(B|KB|MB|GB|TB)$/i;

export interface ScreenerSnapshotMeta {
  /** Parquet file name inside `data/derived/` (validated against SNAPSHOT_FILE_RE). */
  file: string;
  /** Epoch ms when the build finished. */
  generatedAt: number;
  rowCount: number;
  /** YYYY-MM-DD of the newest daily bar covered by the snapshot. */
  latestDate: string | null;
  durationMs: number;
}

export interface ScreenerSnapshotHandle {
  meta: ScreenerSnapshotMeta;
  parquetPath: string;
  /** True when stale by TTL or a daily job requested a rebuild. */
  needsRefresh: boolean;
}

interface SnapshotGlobals {
  inflight: Promise<ScreenerSnapshotMeta> | null;
  lastFailureAt: number;
  lastFailureMessage: string;
}

const G = globalThis as unknown as { __screenerSnapshot?: SnapshotGlobals };

function snapshotState(): SnapshotGlobals {
  if (!G.__screenerSnapshot) {
    G.__screenerSnapshot = {
      inflight: null,
      lastFailureAt: 0,
      lastFailureMessage: "",
    };
  }
  return G.__screenerSnapshot;
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Escape a filesystem path for use inside a single-quoted SQL literal. */
function sqlPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/'/g, "''");
}

function parseSnapshotsMeta(raw: unknown): ScreenerSnapshotMeta | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.file !== "string" || !SNAPSHOT_FILE_RE.test(record.file)) {
    return null;
  }
  if (typeof record.generatedAt !== "number" || !Number.isFinite(record.generatedAt)) {
    return null;
  }
  const rowCount =
    typeof record.rowCount === "number" && Number.isFinite(record.rowCount)
      ? record.rowCount
      : 0;
  const durationMs =
    typeof record.durationMs === "number" && Number.isFinite(record.durationMs)
      ? record.durationMs
      : 0;
  const latestDate =
    typeof record.latestDate === "string" && record.latestDate.trim() !== ""
      ? record.latestDate.trim().slice(0, 10)
      : null;
  return {
    file: record.file,
    generatedAt: record.generatedAt,
    rowCount,
    latestDate,
    durationMs,
  };
}

export function isScreenerSnapshotStale(
  meta: ScreenerSnapshotMeta,
  now: number = Date.now(),
): boolean {
  return now - meta.generatedAt > SNAPSHOT_TTL_MS;
}

async function readSignalMtimeMs(): Promise<number | null> {
  try {
    const stat = await fs.stat(SCREENER_SNAPSHOT_SIGNAL_PATH);
    return stat.mtimeMs;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      console.warn(
        `[screener-snapshot] stat refresh signal failed: ${describeError(err)}`,
      );
    }
    return null;
  }
}

/**
 * Resolve the current snapshot from disk. Returns null when no valid meta or
 * parquet file exists (callers fall back to the legacy query).
 */
export async function readScreenerSnapshot(): Promise<ScreenerSnapshotHandle | null> {
  let text: string;
  try {
    text = await fs.readFile(META_PATH, "utf-8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") {
      console.warn(`[screener-snapshot] read meta failed: ${describeError(err)}`);
    }
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch (err) {
    console.warn(`[screener-snapshot] meta json invalid: ${describeError(err)}`);
    return null;
  }
  const meta = parseSnapshotsMeta(parsed);
  if (!meta) {
    console.warn("[screener-snapshot] meta shape invalid; ignoring snapshot");
    return null;
  }

  const parquetPath = path.join(DERIVED_DIR, meta.file);
  try {
    await fs.access(parquetPath);
  } catch (err) {
    console.warn(
      `[screener-snapshot] parquet missing for ${meta.file}: ${describeError(err)}`,
    );
    return null;
  }
  const signalMtime = await readSignalMtimeMs();
  const needsRefresh =
    isScreenerSnapshotStale(meta) || signalMtime !== null;
  return { meta, parquetPath, needsRefresh };
}

function resolveBuilderThreads(): number {
  const raw = process.env.SCREENER_SNAPSHOT_THREADS?.trim();
  if (!raw) return DEFAULT_BUILDER_THREADS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_BUILDER_THREADS;
  return Math.min(64, Math.max(1, Math.round(parsed)));
}

/**
 * Single-pass aggregation over the daily glob.
 *
 * Semantics mirror the legacy screener SQL:
 *   - latest row per code for close/high/low/pe/pb/turn/isST
 *   - amount from the latest row whose amount is not null (legacy top-by-amount)
 *   - avg(volume) over rows within 20 calendar days of the global max date
 *   - 20d change = newest close / oldest close inside that window - 1 (%)
 */
function buildSnapshotSql(dailyGlob: string): string {
  return `
    WITH prep AS (
      SELECT
        regexp_replace(code, '^[a-z]+\\.', '') AS code,
        date, close, high, low, peTTM, pbMRQ, turn, isST, volume, amount,
        MAX(date) OVER () AS max_date
      FROM read_parquet('${sqlPath(dailyGlob)}')
    ),
    agg AS (
      SELECT
        code,
        MAX(date) AS latest_date,
        FIRST(close ORDER BY date DESC) AS last_close,
        FIRST(high  ORDER BY date DESC) AS last_high,
        FIRST(low   ORDER BY date DESC) AS last_low,
        FIRST(peTTM ORDER BY date DESC) AS last_pe,
        FIRST(pbMRQ ORDER BY date DESC) AS last_pb,
        FIRST(turn  ORDER BY date DESC) AS last_turn,
        FIRST(isST  ORDER BY date DESC) AS last_st,
        FIRST(amount ORDER BY date DESC) FILTER (WHERE amount IS NOT NULL) AS amount,
        AVG(volume) FILTER (WHERE date >= max_date - INTERVAL '20 days') AS avg_volume,
        FIRST(close ORDER BY date DESC)
          FILTER (WHERE date >= max_date - INTERVAL '20 days') AS close_20d_end,
        FIRST(close ORDER BY date ASC)
          FILTER (WHERE date >= max_date - INTERVAL '20 days') AS close_20d_start
      FROM prep
      GROUP BY code
    )
    SELECT
      code,
      latest_date,
      last_close,
      last_high,
      last_low,
      last_pe,
      last_pb,
      last_turn,
      last_st,
      amount,
      avg_volume,
      (close_20d_end / NULLIF(close_20d_start, 0) - 1) * 100 AS change_pct_20d
    FROM agg
  `;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isWindowsRenameConflict(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "EPERM" || code === "EEXIST" || code === "EACCES";
}

async function writeMetaAtomically(meta: ScreenerSnapshotMeta): Promise<void> {
  const tmpPath = path.join(
    DERIVED_DIR,
    `${META_TMP_PREFIX}${process.pid}-${Date.now()}`,
  );
  await fs.writeFile(tmpPath, JSON.stringify(meta, null, 2), "utf-8");

  // Prefer true atomic replace: retry while the destination still exists so
  // readers always see either the old complete meta or the new complete meta.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.rename(tmpPath, META_PATH);
      return;
    } catch (err) {
      if (!isWindowsRenameConflict(err) || attempt === 4) break;
      await delay(25 * (attempt + 1));
    }
  }

  // Last-resort Windows fallback when a reader keeps the destination locked.
  // There is a short non-atomic gap here, but readers fall back safely and the
  // next successful build restores the meta. If this also fails, the temp file
  // is removed and the build fails without publishing a partial snapshot.
  console.warn(
    `[screener-snapshot] atomic meta rename still locked; using remove-and-rename fallback for ${META_PATH}`,
  );
  try {
    await fs.rm(META_PATH, { force: true });
    await fs.rename(tmpPath, META_PATH);
  } catch (err) {
    try {
      await fs.rm(tmpPath, { force: true });
    } catch (cleanupErr) {
      console.warn(
        `[screener-snapshot] failed to remove temp meta ${tmpPath}: ${describeError(cleanupErr)}`,
      );
    }
    throw err;
  }
}

function parseSnapshotTimestampMs(fileName: string): number {
  const match = /^screener_snapshot_(\d+)\.parquet$/.exec(fileName);
  if (!match) return 0;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function cleanupDerivedDir(keepFile: string): Promise<void> {
  let entries: string[];
  try {
    entries = await fs.readdir(DERIVED_DIR);
  } catch (err) {
    console.warn(`[screener-snapshot] readdir derived failed: ${describeError(err)}`);
    return;
  }
  // Keep the previous generation alongside the new one: a request that
  // resolved the old meta just before the swap may still be reading its
  // parquet file. It is removed on the next refresh.
  const previousSnapshots = entries
    .filter((entry) => SNAPSHOT_FILE_RE.test(entry) && entry !== keepFile)
    .sort((a, b) => parseSnapshotTimestampMs(b) - parseSnapshotTimestampMs(a));
  const keepPrevious = previousSnapshots[0];

  for (const entry of entries) {
    if (entry === keepFile || entry === keepPrevious) continue;
    const isOldSnapshot = SNAPSHOT_FILE_RE.test(entry);
    const isStaleTmp = entry.startsWith(META_TMP_PREFIX);
    if (!isOldSnapshot && !isStaleTmp) continue;
    try {
      await fs.rm(path.join(DERIVED_DIR, entry), { force: true });
    } catch (err) {
      console.warn(
        `[screener-snapshot] failed to remove ${entry}: ${describeError(err)}`,
      );
    }
  }
}

async function buildSnapshot(): Promise<ScreenerSnapshotMeta> {
  const startedAt = Date.now();
  await fs.mkdir(DERIVED_DIR, { recursive: true });
  // Any daily-job signal that existed before this build started is satisfied
  // once this build commits; a newer signal arriving mid-build is kept so the
  // next read triggers another refresh.
  const signalBeforeBuild = await readSignalMtimeMs();

  const dailyGlob = path.join(DAILY_DIR, "[0-9]*.parquet");
  const fileName = `${SNAPSHOT_PREFIX}${startedAt}.parquet`;
  const parquetPath = path.join(DERIVED_DIR, fileName);

  const instance = await DuckDBInstance.create();
  try {
    const conn = await instance.connect();
    try {
      const threads = resolveBuilderThreads();
      await conn.run(`SET threads = ${threads}`);
      // Apply the same memory cap as the main connection so a background build
      // can't exhaust RAM on small instances (it scans the full 1.2 GB glob).
      const memoryLimit = process.env.DUCKDB_MEMORY_LIMIT?.trim();
      if (memoryLimit && MEMORY_LIMIT_RE.test(memoryLimit)) {
        await conn.run(`SET memory_limit = '${memoryLimit}'`);
      }
      await conn.run(
        `COPY (${buildSnapshotSql(dailyGlob)}) TO '${sqlPath(parquetPath)}' (FORMAT PARQUET)`,
      );
      const reader = await conn.runAndReadAll(
        `SELECT COUNT(*) AS n, CAST(MAX(latest_date) AS VARCHAR) AS latest
         FROM read_parquet('${sqlPath(parquetPath)}')`,
      );
      const rows = reader.getRowObjects() as Array<{
        n?: unknown;
        latest?: unknown;
      }>;
      const rowCount = Number(rows[0]?.n ?? 0);
      const rawLatest = rows[0]?.latest;
      const latestDate =
        rawLatest === null || rawLatest === undefined
          ? null
          : String(rawLatest).slice(0, 10);
      if (rowCount <= 0) {
        throw new Error("snapshot build produced zero rows");
      }
      const meta: ScreenerSnapshotMeta = {
        file: fileName,
        generatedAt: Date.now(),
        rowCount,
        latestDate,
        durationMs: Date.now() - startedAt,
      };
      await writeMetaAtomically(meta);
      await cleanupDerivedDir(fileName);
      if (signalBeforeBuild !== null) {
        const signalNow = await readSignalMtimeMs();
        if (signalNow !== null && signalNow <= startedAt) {
          try {
            await fs.rm(SCREENER_SNAPSHOT_SIGNAL_PATH, { force: true });
          } catch (err) {
            console.warn(
              `[screener-snapshot] failed to clear refresh signal: ${describeError(err)}`,
            );
          }
        }
      }
      return meta;
    } finally {
      conn.closeSync();
    }
  } catch (err) {
    // Do not leave a partial parquet behind on failure.
    try {
      await fs.rm(parquetPath, { force: true });
    } catch (cleanupErr) {
      console.warn(
        `[screener-snapshot] cleanup after failure failed: ${describeError(cleanupErr)}`,
      );
    }
    throw err;
  } finally {
    instance.closeSync();
  }
}

/**
 * Force a rebuild (single-flight across callers). Throws on build failure.
 * Daily job completion calls this; failures are recorded for backoff and
 * should be caught by the caller.
 */
export function refreshScreenerSnapshot(reason: string): Promise<ScreenerSnapshotMeta> {
  const state = snapshotState();
  if (state.inflight) return state.inflight;

  const task = (async (): Promise<ScreenerSnapshotMeta> => {
    try {
      const meta = await buildSnapshot();
      state.lastFailureAt = 0;
      state.lastFailureMessage = "";
      console.log(
        `[screener-snapshot] built ${meta.file} rows=${meta.rowCount} latest=${meta.latestDate ?? "n/a"} in ${meta.durationMs}ms (${reason})`,
      );
      return meta;
    } catch (err) {
      state.lastFailureAt = Date.now();
      state.lastFailureMessage = describeError(err);
      throw err;
    }
  })();

  state.inflight = task;
  const clear = (): void => {
    if (state.inflight === task) state.inflight = null;
  };
  task.then(clear, clear);
  return task;
}

/**
 * Background guard used by read paths: refreshes only when the snapshot is
 * missing or stale, respects failure backoff, and never throws.
 */
export async function ensureScreenerSnapshotFresh(reason: string): Promise<void> {
  const state = snapshotState();
  if (state.inflight) return;
  const now = Date.now();
  if (now - state.lastFailureAt < RETRY_BACKOFF_MS) return;

  const handle = await readScreenerSnapshot();
  if (handle && !handle.needsRefresh) return;

  try {
    await refreshScreenerSnapshot(reason);
  } catch (err) {
    console.warn(
      `[screener-snapshot] refresh failed (${reason}): ${describeError(err)}`,
    );
  }
}
