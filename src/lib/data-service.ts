import { promises as fs } from "fs";
import { spawn } from "child_process";
import path from "path";
import { DuckDBInstance } from "@duckdb/node-api";
import type { DuckDBConnection } from "@duckdb/node-api";
import { resolvePythonBin, withNetworkProxyEnv } from "./network-settings-store";
import { APP_ROOT, DATA_DIR as APP_DATA_DIR } from "./app-paths";
import {
  ensureScreenerSnapshotFresh,
  readScreenerSnapshot,
  refreshScreenerSnapshot,
} from "./screener-snapshot";
import type { ScreenerSnapshotHandle } from "./screener-snapshot";

type SqlParam = string | number | boolean | bigint | null;

type StockRow = Record<string, unknown>;

type GlobalWithDataService = typeof globalThis & {
  __dataServiceState?: DataServiceInternal;
};

const REPO_ROOT = APP_ROOT;
const DATA_DIR = APP_DATA_DIR;
const STOCK_LIST_PATH = path.join(DATA_DIR, "stock_list.parquet");
const DAILY_DIR = path.join(DATA_DIR, "daily");

/** A股 codes are always 6 digits; used to keep interpolated view names safe. */
const CODE_RE = /^\d{6}$/;

/** Escape a filesystem path for use inside a single-quoted SQL literal. */
function sqlPath(filePath: string): string {
  return filePath.replace(/\\/g, "/").replace(/'/g, "''");
}

function optionalPositiveIntEnv(name: string, max = 64): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  // Cap to avoid absurd thread counts exhausting memory on large machines.
  return Math.min(max, Math.round(parsed));
}

/** Only simple DuckDB memory-limit strings are accepted from env. */
const MEMORY_LIMIT_RE = /^\d+(\.\d+)?\s*(B|KB|MB|GB|TB)$/i;

export interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

export interface ListStocksFilter {
  market?: string;
  q?: string;
  page: number;
  pageSize: number;
}

export interface ListStocksResult {
  items: Stock[];
  total: number;
}

export interface DailyBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

export interface GetDailyOpts {
  start?: string;
  end?: string;
  adjust?: "none" | "qfq" | "hfq";
}

export interface MinuteBar {
  datetime: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

export type ProgressDir = "daily" | "minute_5m" | "minute_10m";

export interface ProgressInfo {
  done: number;
  total: number;
  failed: number;
  sample: string[];
}

export interface MarketBreakdown {
  sh: number;
  sz: number;
  bj: number;
}

/**
 * Filter shape for the Phase 5 screener. Each range field is `[min?, max?]`
 * with either side omitted meaning "unbounded on that side". Numeric ranges
 * use `undefined` (not `null`) to indicate "no constraint" so the SQL builder
 * can skip them cleanly.
 */
export interface ScreenFilter {
  market?: "SH" | "SZ" | "BJ";
  industries?: string[];
  status?: string;
  lastClose?: [number?, number?];
  lastPe?: [number?, number?];
  lastPb?: [number?, number?];
  lastTurn?: [number?, number?];
  isSt?: 0 | 1;
  /** 20-day average daily volume, in shares (股) as stored in the daily parquet. */
  avgVolumeN?: [number?, number?];
  /** 20-day price change, in percent (e.g. `5` means +5%). */
  changePctN?: [number?, number?];
  excludeLimit?: boolean;
  nameSearch?: string;
}

export interface SortSpec {
  field:
    | "code"
    | "last_close"
    | "last_pe"
    | "last_pb"
    | "last_turn"
    | "avg_volume"
    | "change_pct_20d";
  dir: "ASC" | "DESC";
}

export interface ScreenRow {
  code: string;
  name: string;
  market: string;
  industry: string | null;
  last_close: number | null;
  last_pe: number | null;
  last_pb: number | null;
  last_turn: number | null;
  avg_volume: number | null;
  change_pct_20d: number | null;
  is_st: number | null;
}

interface DataServiceInternal {
  instance: DuckDBInstance;
  conn: DuckDBConnection;
  dailyFiles: Set<string>;
  /** Codes for which a `daily_<code>` view has already been created on `conn`. */
  registeredDaily: Set<string>;
  /** Codes for which an `adjust_factors_<code>` view has already been created on `conn`. */
  registeredAdjust: Set<string>;
  /** In-flight connection creations, so parallel API calls reuse real work. */
  connecting: Map<string, Promise<DuckDBConnection>>;
  /** Fixed-size pool for independent read-only requests. */
  readConnections: Map<string, DuckDBConnection>;
  /** Slots currently handed to a caller (including waiters receiving a slot). */
  busyReadSlots: Set<string>;
  idleReadSlots: string[];
  readWaiters: Array<(slot: string) => void>;
}

export function resolveReadConnectionPoolSize(): number {
  return optionalPositiveIntEnv("DUCKDB_READ_POOL_SIZE", 16) ?? 4;
}

export class DataService {
  private static instance: DataService | null = null;
  private state: DataServiceInternal | null = null;

  static getInstance(): DataService {
    if (!DataService.instance) {
      DataService.instance = new DataService();
    }
    return DataService.instance;
  }

  private initPromise: Promise<void> | null = null;

  async init(): Promise<void> {
    if (this.state) return;

    const cached = (globalThis as GlobalWithDataService).__dataServiceState;
    if (cached) {
      this.state = cached;
      return;
    }

    if (!this.initPromise) {
      this.initPromise = this.doInit().finally(() => {
        this.initPromise = null;
      });
    }
    return this.initPromise;
  }

  private async doInit(): Promise<void> {
    if (this.state) return;
    const cached = (globalThis as GlobalWithDataService).__dataServiceState;
    if (cached) {
      this.state = cached;
      return;
    }

    const instance = await DuckDBInstance.create();
    const conn = await instance.connect();

    // Optional resource tuning for small cloud instances (off by default so
    // local runs keep DuckDB's automatic thread/memory defaults).
    const duckThreads = optionalPositiveIntEnv("DUCKDB_THREADS");
    if (duckThreads !== null) {
      await conn.run(`SET threads = ${duckThreads}`);
    }
    const memoryLimit = process.env.DUCKDB_MEMORY_LIMIT?.trim();
    if (memoryLimit && MEMORY_LIMIT_RE.test(memoryLimit)) {
      await conn.run(`SET memory_limit = '${memoryLimit}'`);
    }

    const sql = `CREATE OR REPLACE VIEW stock_list AS
                 SELECT * FROM read_parquet('${STOCK_LIST_PATH.replace(/\\/g, "/")}')`;
    await conn.run(sql);

    const dailyFiles = new Set<string>();
    try {
      const entries = await fs.readdir(DAILY_DIR);
      for (const entry of entries) {
        if (entry.endsWith(".parquet")) {
          const code = entry.replace(".parquet", "");
          // The dir also holds bookkeeping files (e.g. _progress.parquet) that are
          // not stocks. Only 6-digit codes are real, and restricting to them keeps
          // the code safe to interpolate into a `daily_<code>` view name.
          if (CODE_RE.test(code)) dailyFiles.add(code);
        }
      }
    } catch {
      console.warn("daily dir not found:", DAILY_DIR);
    }

    this.state = {
      instance,
      conn,
      dailyFiles,
      registeredDaily: new Set<string>(),
      registeredAdjust: new Set<string>(),
      connecting: new Map<string, Promise<DuckDBConnection>>(),
      readConnections: new Map<string, DuckDBConnection>(),
      busyReadSlots: new Set<string>(),
      idleReadSlots: [],
      readWaiters: []
    };
    (globalThis as GlobalWithDataService).__dataServiceState = this.state;
    console.log(`DataService.init done: stock_list + ${dailyFiles.size} daily files cached`);
  }

  async getStock(code: string): Promise<Stock | null> {
    return this.withReadConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT code, name, market, industry, list_date, status
         FROM stock_list WHERE code = $1 LIMIT 1`,
        [code]
      );
      const rows = reader.getRowObjects() as StockRow[];
      if (rows.length === 0) return null;
      const r = rows[0];
      return {
        code: String(r.code),
        name: String(r.name),
        market: this.normalizeMarket(r.market),
        industry: r.industry == null ? null : String(r.industry),
        list_date: this.normalizeDate(r.list_date),
        status: String(r.status)
      };
    });
  }

  async getStocksByCodes(codes: string[]): Promise<Stock[]> {
    const validCodes = Array.from(new Set(codes.filter((code) => CODE_RE.test(code))));
    if (validCodes.length === 0) return [];
    return this.withReadConnection(async (conn) => {
      const placeholders = validCodes.map((_, index) => `$${index + 1}`).join(", ");
      const reader = await conn.runAndReadAll(
        `SELECT code, name, market, industry, list_date, status
         FROM stock_list WHERE code IN (${placeholders})`,
        validCodes,
      );
      return (reader.getRowObjects() as StockRow[]).map((row) => ({
        code: String(row.code),
        name: String(row.name),
        market: this.normalizeMarket(row.market),
        industry: row.industry == null ? null : String(row.industry),
        list_date: this.normalizeDate(row.list_date),
        status: String(row.status),
      }));
    });
  }

  async listStocks(filter: ListStocksFilter): Promise<ListStocksResult> {
    await this.ensureReady();

    const conditions: string[] = [];
    const params: SqlParam[] = [];
    if (filter.market) {
      // Parquet stores Chinese market names ("上交所"...), while the API/UI uses
      // the canonical "SH"/"SZ"/"BJ" codes. Match either form so the filter works
      // regardless of how the source data was generated.
      conditions.push(`market IN ($${params.length + 1}, $${params.length + 2})`);
      params.push(filter.market, this.toRawMarket(filter.market));
    }
    if (filter.q) {
      // Literal substring semantics for the search box; `%` / `_` must not act
      // as LIKE wildcards (consistent with screener nameSearch).
      const literal = filter.q.replace(/[\\%_]/g, "\\$&");
      conditions.push(
        `(code LIKE $${params.length + 1} ESCAPE '\\' OR name LIKE $${params.length + 2} ESCAPE '\\')`
      );
      params.push(`%${literal}%`, `%${literal}%`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const offset = (filter.page - 1) * filter.pageSize;

    return this.withReadConnection(async (conn) => {
      const totalReader = await conn.runAndReadAll(
        `SELECT COUNT(*) AS n FROM stock_list ${where}`,
        params
      );
      const total = Number((totalReader.getRowObjects() as Record<string, unknown>[])[0].n);

      const pageReader = await conn.runAndReadAll(
        `SELECT code, name, market, industry, list_date, status
         FROM stock_list ${where}
         ORDER BY code
         LIMIT ${filter.pageSize} OFFSET ${offset}`,
        params
      );

      const items = (pageReader.getRowObjects() as StockRow[]).map(r => ({
        code: String(r.code),
        name: String(r.name),
        market: this.normalizeMarket(r.market),
        industry: r.industry == null ? null : String(r.industry),
        list_date: this.normalizeDate(r.list_date),
        status: String(r.status)
      }));

      return { items, total };
    });
  }

  /** Distinct non-empty industry names from stock_list (used by screener facets). */
  async listIndustries(): Promise<string[]> {
    return this.withReadConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT DISTINCT industry FROM stock_list
         WHERE industry IS NOT NULL AND trim(CAST(industry AS VARCHAR)) <> ''`
      );
      const rows = reader.getRowObjects() as { industry?: unknown }[];
      const out: string[] = [];
      for (const row of rows) {
        if (row.industry === null || row.industry === undefined) continue;
        const value = String(row.industry).trim();
        if (value !== "") out.push(value);
      }
      return out;
    });
  }

  /** Inverse of normalizeMarket: canonical code -> value as stored in the parquet. */
  private toRawMarket(market: string): string {
    if (market === "SH") return "上交所";
    if (market === "SZ") return "深交所";
    if (market === "BJ") return "北交所";
    return market;
  }

  private normalizeMarket(raw: unknown): "SH" | "SZ" | "BJ" {
    if (raw === "SH" || raw === "SZ" || raw === "BJ") return raw;
    if (raw === "上交所") return "SH";
    if (raw === "深交所") return "SZ";
    if (raw === "北交所") return "BJ";
    // Unknown value: fall back to casting raw string if possible, else "SH" as safe default
    if (typeof raw === "string") return (raw as "SH" | "SZ" | "BJ");
    return "SH";
  }

  private normalizeDate(raw: unknown): string {
    if (raw == null) return "";
    if (typeof raw === "string") return raw;
    if (raw instanceof Date) return raw.toISOString().slice(0, 10);
    // DuckDBTimestampNanosecondsValue shape: { nanos: bigint }
    const nanos = (raw as { nanos?: bigint | number } | null)?.nanos;
    // Divide in bigint: nanosecond counts for modern dates exceed Number's
    // 53-bit safe range, so Number(nanos) first would be lossy.
    if (typeof nanos === "bigint") {
      return new Date(Number(nanos / 1_000_000n)).toISOString().slice(0, 10);
    }
    if (typeof nanos === "number") {
      return new Date(nanos / 1_000_000).toISOString().slice(0, 10);
    }
    return "";
  }

  hasDaily(code: string): boolean {
    return this.state?.dailyFiles.has(code) ?? false;
  }

  /**
   * Daily bars for `code`, ascending by date.
   * Returns [] when no daily parquet exists for the code.
   *
   * `opts.adjust`:
   *   - "none" (default): raw unadjusted prices.
   *   - "qfq": 前复权. Multiplies each bar by `latestFactor / curFactor`,
   *     where `curFactor` is the carried-forward BaoStock adjust factor for
   *     that day. The latest day's close is preserved.
   *   - "hfq": 后复权. Multiplies each bar by `curFactor` directly.
   */
  async getDaily(code: string, opts: GetDailyOpts = {}): Promise<DailyBar[]> {
    await this.init();
    if (!this.state) throw new Error("DataService not initialized");

    if (!this.hasDaily(code)) return [];

    await this.ensureDailyView(code);

    const conditions: string[] = ["1=1"];
    const params: SqlParam[] = [];
    // `date` is TIMESTAMP_NS in the parquet; cast the YYYY-MM-DD bounds so the
    // comparison is timestamp-vs-timestamp rather than relying on implicit casts.
    if (opts.start) {
      conditions.push(`date >= CAST($${params.length + 1} AS TIMESTAMP)`);
      params.push(opts.start);
    }
    if (opts.end) {
      conditions.push(`date <= CAST($${params.length + 1} AS TIMESTAMP)`);
      params.push(opts.end);
    }
    const where = `WHERE ${conditions.join(" AND ")}`;

    if (opts.adjust && opts.adjust !== "none") {
      const factors = await this.ensureAdjustFactors(code);
      if (factors.length === 0) {
        console.warn(`adjust factor fetch failed for ${code}, returning raw`);
        // fall through to raw
      } else {
        const latestFactor = factors[factors.length - 1].factor;
        // BaoStock's adjust_factor parquet only contains rows for event days.
        // Use a correlated subquery to carry the most recent event's factor
        // forward to non-event days. NULL `cur` (no event yet) defaults to 1.0.
        const rows = await this.withReadConnection(async (conn) => {
          const reader = await conn.runAndReadAll(
            `SELECT
               d.date, d.open, d.high, d.low, d.close, d.volume, d.amount,
               COALESCE(
                 (SELECT factor FROM adjust_factors_${code} af
                  WHERE CAST(af.date AS DATE) <= CAST(d.date AS DATE)
                  ORDER BY af.date DESC LIMIT 1),
                 1.0
               ) AS cur
             FROM daily_${code} d
             ${where}
             ORDER BY d.date`,
            params
          );
          return reader.getRowObjects() as Record<string, unknown>[];
        });
        return rows.map(r => {
          const cur = Number(r.cur);
          const safeCur = Number.isFinite(cur) && cur > 0 ? cur : 1.0;
          const ratio = opts.adjust === "qfq" ? latestFactor / safeCur : safeCur;
          return {
            date: this.normalizeDate(r.date),
            open: Number(r.open) * ratio,
            high: Number(r.high) * ratio,
            low: Number(r.low) * ratio,
            close: Number(r.close) * ratio,
            volume: Number(r.volume),
            amount: Number(r.amount)
          };
        });
      }
    }

    const rows = await this.withReadConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT date, open, high, low, close, volume, amount
         FROM daily_${code} ${where}
         ORDER BY date`,
        params
      );
      return reader.getRowObjects() as Record<string, unknown>[];
    });

    return rows.map(r => ({
      // date arrives as DuckDBTimestampNanosecondsValue, not a string.
      date: this.normalizeDate(r.date),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      // volume is BIGINT -> bigint in JS; Number() is required, not cosmetic.
      volume: Number(r.volume),
      amount: Number(r.amount)
    }));
  }

  /**
   * Minute bars for `code` at `period` minutes (5 or 10), ascending by time.
   * Returns [] when no minute parquet exists for the code.
   *
   * `date` (optional): YYYY-MM-DD bounds to a single trading day. Without a
   * date, returns ALL bars for the code (likely a lot — UI should default to
   * a date).
   *
   * The minute parquet schema has been probed: the time column is `day`
   * (string like "2026-06-11 11:25:00") and numeric columns arrive as strings
   * (the parquet is duckdb→pandas with default object dtype). We cast everything
   * explicitly in SQL to avoid relying on JS coercion.
   */
  async getMinute(code: string, period: "5" | "10", date?: string): Promise<MinuteBar[]> {
    await this.init();
    if (!this.state) throw new Error("DataService not initialized");
    if (!CODE_RE.test(code)) throw new Error(`invalid code: ${code}`);

    const folder = period === "5" ? "minute_5m" : "minute_10m";
    const file = path.join(DATA_DIR, folder, `${code}_${period}m.parquet`);
    let exists = false;
    try {
      await fs.access(file);
      exists = true;
    } catch {
      exists = false;
    }
    if (!exists) return [];

    const escaped = file.replace(/\\/g, "/").replace(/'/g, "''");
    const conditions: string[] = [];
    const params: SqlParam[] = [];
    if (date) {
      // The `day` column is a string like "2026-06-11 11:25:00", so we compare
      // by prefix. Escape LIKE wildcards just in case.
      const escapedDate = date.replace(/[\\%_]/g, "\\$&");
      conditions.push(`day LIKE $${params.length + 1} ESCAPE '\\'`);
      params.push(`${escapedDate}%`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const rows = await this.withReadConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT day, open, high, low, close, volume, amount
         FROM read_parquet('${escaped}') ${where}
         ORDER BY day`,
        params
      );
      return reader.getRowObjects() as Record<string, unknown>[];
    });

    return rows.map(r => ({
      datetime: String(r.day),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
      amount: Number(r.amount)
    }));
  }

  /**
   * Phase 5 screener query. Joins stock_list against per-code aggregates
   * derived from `data/daily/[0-9]*.parquet`. Returns `{ total, items }` where
   * `total` is computed via `COUNT(*) OVER ()` so we don't run a second query.
   *
   * All user-supplied values are bound via `$N` placeholders. The only string
   * interpolation is the glob path (constructed by us from DATA_DIR, not user
   * input) and the whitelisted sort field/direction.
   */
  async searchStocks(
    filter: ScreenFilter,
    sort: SortSpec,
    page: number,
    pageSize: number
  ): Promise<{ total: number; items: ScreenRow[] }> {
    await this.ensureReady();

    // Prefer the materialized snapshot (one small parquet) and fall back to the
    // legacy full daily-glob scan when no snapshot exists yet.
    const snapshot = await readScreenerSnapshot();
    if (!snapshot) {
      void ensureScreenerSnapshotFresh("screener search without snapshot");
    } else if (snapshot.needsRefresh) {
      void ensureScreenerSnapshotFresh("screener search with stale snapshot");
    }

    if (snapshot) {
      try {
        return await this.runScreenerQuery(filter, sort, page, pageSize, snapshot);
      } catch (err) {
        // A deleted/corrupt snapshot must not break the screener until the next
        // TTL refresh. Log the cause, FORCE a background rebuild (TTL/freshness
        // checks would otherwise skip it and keep serving the slow fallback),
        // and serve this request through the legacy full-scan SQL.
        console.error(
          "screener snapshot query failed; falling back to legacy scan:",
          err,
        );
        void refreshScreenerSnapshot("screener snapshot query failed").catch((refreshErr) => {
          console.warn("screener snapshot rebuild after query failure failed:", refreshErr);
        });
      }
    }
    return this.runScreenerQuery(filter, sort, page, pageSize, null);
  }

  private async runScreenerQuery(
    filter: ScreenFilter,
    sort: SortSpec,
    page: number,
    pageSize: number,
    snapshot: ScreenerSnapshotHandle | null,
  ): Promise<{ total: number; items: ScreenRow[] }> {
    const avgVolumeExpr = snapshot ? "l.avg_volume" : "w.avg_volume";
    const changePctExpr = snapshot ? "l.change_pct_20d" : "w.change_pct_20d";

    // Whitelist sort field + direction; DuckDB does not parameterize column
    // names so we have to interpolate, but only from a fixed allowlist.
    const SORT_FIELD_MAP: Record<SortSpec["field"], string> = {
      code: "s.code",
      last_close: "l.last_close",
      last_pe: "l.last_pe",
      last_pb: "l.last_pb",
      last_turn: "l.last_turn",
      avg_volume: avgVolumeExpr,
      change_pct_20d: changePctExpr
    };
    const sortField = SORT_FIELD_MAP[sort.field];
    if (!sortField) throw new Error(`invalid sort field: ${sort.field}`);
    const sortDir = sort.dir === "DESC" ? "DESC" : "ASC";

    // Absolute globs (DuckDB resolves relative paths against the process cwd,
    // which is not the data directory). `[0-9]*.parquet` matches every daily
    // code file but skips `_progress.parquet`, which lives in the same
    // directory and has a different schema.
    const dailyGlob = sqlPath(path.join(DATA_DIR, "daily", "[0-9]*.parquet"));
    const stockListPath = sqlPath(path.join(DATA_DIR, "stock_list.parquet"));

    const conditions: string[] = [];
    const params: SqlParam[] = [];

    if (filter.market) {
      // stock_list.market stores Chinese names; match the canonical form too.
      conditions.push(
        `s.market IN ($${params.length + 1}, $${params.length + 2})`
      );
      params.push(filter.market, this.toRawMarket(filter.market));
    }
    if (filter.industries && filter.industries.length > 0) {
      const placeholders = filter.industries
        .map((_, i) => `$${params.length + 1 + i}`)
        .join(", ");
      conditions.push(`s.industry IN (${placeholders})`);
      params.push(...filter.industries);
    }
    if (filter.status) {
      conditions.push(`s.status = $${params.length + 1}`);
      params.push(filter.status);
    }
    if (filter.nameSearch && filter.nameSearch.trim() !== "") {
      // Treat user input as a literal substring, not a LIKE pattern: escape
      // `\`, `%`, `_` so `%` no longer matches every stock and `_` no longer
      // matches an arbitrary single character.
      const literal = filter.nameSearch.trim().replace(/[\\%_]/g, "\\$&");
      conditions.push(`s.name LIKE $${params.length + 1} ESCAPE '\\'`);
      params.push(`%${literal}%`);
    }
    if (filter.isSt !== undefined) {
      conditions.push(`l.last_st = $${params.length + 1}`);
      params.push(filter.isSt);
    }
    if (filter.excludeLimit === true) {
      // 一字板 = high == low on the latest bar (open/close pinned to the same value).
      // Excluding the high==low pair removes the no-trade range rows.
      conditions.push(`l.last_high <> l.last_low`);
    }

    // Range helper: emits BETWEEN when both bounds present, otherwise
    // half-open comparison. If the range is undefined or both bounds are
    // undefined, no constraint is added.
    const addRange = (col: string, range: [number?, number?] | undefined) => {
      if (!range) return;
      const [lo, hi] = range;
      if (lo !== undefined && hi !== undefined) {
        conditions.push(`${col} BETWEEN $${params.length + 1} AND $${params.length + 2}`);
        params.push(lo, hi);
      } else if (lo !== undefined) {
        conditions.push(`${col} >= $${params.length + 1}`);
        params.push(lo);
      } else if (hi !== undefined) {
        conditions.push(`${col} <= $${params.length + 1}`);
        params.push(hi);
      }
    };
    addRange("l.last_close", filter.lastClose);
    addRange("l.last_pe", filter.lastPe);
    addRange("l.last_pb", filter.lastPb);
    addRange("l.last_turn", filter.lastTurn);
    addRange(avgVolumeExpr, filter.avgVolumeN);
    addRange(changePctExpr, filter.changePctN);

    const where = `WHERE 1=1` + (conditions.length ? ` AND ${conditions.join(" AND ")}` : "");
    const offset = (page - 1) * pageSize;

    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;
    params.push(pageSize, offset);

    // With a snapshot present, the latest + 20d metrics live in one small
    // parquet already keyed by bare 6-digit code, so no regexp join or daily
    // glob scan is needed. The legacy branch stays as a fallback while the
    // first snapshot is being built.
    let prelude = "";
    let joins: string;
    let metricSelect: string;
    if (snapshot) {
      const snapPath = sqlPath(snapshot.parquetPath);
      joins = `LEFT JOIN read_parquet('${snapPath}') l ON l.code = s.code`;
      metricSelect = "l.avg_volume, l.change_pct_20d";
    } else {
      // JOIN key: daily code is `sh.600000` etc.; strip the `<prefix>.` to align
      // with stock_list's bare 6-digit codes. `regexp_replace` keeps us off the
      // brittle `REPLACE(..., '.', '')` path (which would leave the letters).
      prelude = `WITH latest AS (
        SELECT code,
          FIRST(close ORDER BY date DESC) AS last_close,
          FIRST(high  ORDER BY date DESC) AS last_high,
          FIRST(low   ORDER BY date DESC) AS last_low,
          FIRST(peTTM ORDER BY date DESC) AS last_pe,
          FIRST(pbMRQ ORDER BY date DESC) AS last_pb,
          FIRST(turn  ORDER BY date DESC) AS last_turn,
          FIRST(isST  ORDER BY date DESC) AS last_st
        FROM read_parquet('${dailyGlob}')
        GROUP BY code
      ),
      window_20d AS (
        SELECT code,
          AVG(volume) AS avg_volume,
          -- Expressed in percent (not a 0-1 ratio) so the screener filter and
          -- the table column share the unit the UI labels advertise.
          (FIRST(close ORDER BY date DESC) / NULLIF(FIRST(close ORDER BY date ASC), 0) - 1) * 100
            AS change_pct_20d
        FROM read_parquet('${dailyGlob}')
        WHERE date >= (SELECT MAX(date) FROM read_parquet('${dailyGlob}')) - INTERVAL '20 days'
        GROUP BY code
      )`;
      joins = `LEFT JOIN latest    l ON regexp_replace(l.code, '^[a-z]+\\.', '') = s.code
      LEFT JOIN window_20d w ON regexp_replace(w.code, '^[a-z]+\\.', '') = s.code`;
      metricSelect = "w.avg_volume, w.change_pct_20d";
    }

    const sql = `
      ${prelude}
      SELECT
        s.code, s.name, s.market, s.industry,
        l.last_close, l.last_pe, l.last_pb, l.last_turn,
        ${metricSelect},
        l.last_st AS is_st,
        COUNT(*) OVER () AS total_count
      FROM read_parquet('${stockListPath}') s
      ${joins}
      ${where}
      ORDER BY ${sortField} ${sortDir} NULLS LAST, s.code ${sortDir}
      LIMIT $${limitParam} OFFSET $${offsetParam}
    `;

    const rows = await this.withReadConnection(async (conn) => {
      const reader = await conn.runAndReadAll(sql, params);
      return reader.getRowObjects() as Record<string, unknown>[];
    });

    // COUNT(*) OVER () returns the same value on every row. When the result
    // is empty the window function has no row to attach to, so total is 0 —
    // callers can treat that as "no matches" and the next page-load will
    // refresh anyway.
    const total = rows.length > 0 ? Number(rows[0].total_count) : 0;

    const items: ScreenRow[] = rows.map(r => ({
      code: String(r.code),
      name: String(r.name),
      market: this.normalizeMarket(r.market),
      industry: r.industry == null ? null : String(r.industry),
      last_close: r.last_close == null ? null : Number(r.last_close),
      last_pe: r.last_pe == null ? null : Number(r.last_pe),
      last_pb: r.last_pb == null ? null : Number(r.last_pb),
      last_turn: r.last_turn == null ? null : Number(r.last_turn),
      avg_volume: r.avg_volume == null ? null : Number(r.avg_volume),
      change_pct_20d: r.change_pct_20d == null ? null : Number(r.change_pct_20d),
      is_st: r.is_st == null ? null : Number(r.is_st)
    }));

    return { total, items };
  }

  /**
   * Top N stocks by latest-trading-day 成交额. Uses a DuckDB QUALIFY/ROW_NUMBER
   * CTE to pick each code's most recent row's `amount`, then ORDER BY DESC.
   * Pure read; safe to cache the result for ~5 minutes.
   *
   * Daily parquet `code` column stores `<exchange>.<6-digit>` (e.g. `sh.600000`);
   * strip the prefix so callers see bare 6-digit codes that match the API
   * surface (and the UserWatchlist code column).
   */
  async getTopByAmount(n: number): Promise<string[]> {
    await this.ensureReady();
    // Validate n: must be a positive finite number. The brief originally used
    // `Math.max(1, Math.floor(n))`, which silently coerces NaN/undefined/
    // negative/infinite values to 1 instead of failing loudly. Reject invalid
    // input so callers can't generate unsafe SQL via interpolation.
    if (!Number.isFinite(n) || n <= 0) {
      throw new RangeError(`getTopByAmount: n must be a positive finite number, got ${n}`);
    }
    // Cap the interpolated LIMIT so an absurd n can't produce an out-of-range
    // BIGINT literal; the whole market is only ~5k codes anyway.
    const limit = Math.min(Math.floor(n), 10000);

    const snapshot = await readScreenerSnapshot();
    if (snapshot) {
      if (snapshot.needsRefresh) {
        void ensureScreenerSnapshotFresh("top-by-amount with stale snapshot");
      }
      try {
        const snapPath = sqlPath(snapshot.parquetPath);
        const rows = await this.withReadConnection(async (readConn) => {
          const reader = await readConn.runAndReadAll(
            `SELECT code
             FROM read_parquet('${snapPath}')
             WHERE amount IS NOT NULL
             ORDER BY amount DESC
             LIMIT ${limit}`
          );
          return reader.getRowObjects() as { code?: unknown }[];
        });
        return rows.map((row) => String(row.code));
      } catch (err) {
        // Serve from the raw daily files if the snapshot disappeared/corrupted,
        // and force a rebuild so the slow path is not used until the TTL expires.
        console.error(
          "top-by-amount snapshot query failed; falling back to legacy scan:",
          err,
        );
        void refreshScreenerSnapshot("top-by-amount snapshot query failed").catch((refreshErr) => {
          console.warn("top-by-amount snapshot rebuild after query failure failed:", refreshErr);
        });
      }
    } else {
      void ensureScreenerSnapshotFresh("top-by-amount without snapshot");
    }

    // Legacy fallback: Glob every daily code file, skip _progress.parquet
    // (different schema).
    const dailyGlob = sqlPath(path.join(DATA_DIR, "daily", "[0-9]*.parquet"));
    const sql = `
      SELECT regexp_replace(code, '^[a-z]+\\.', '') AS code
      FROM read_parquet('${dailyGlob}')
      WHERE amount IS NOT NULL
      QUALIFY ROW_NUMBER() OVER (PARTITION BY code ORDER BY date DESC) = 1
      ORDER BY amount DESC
      LIMIT ${limit}
    `;
    const rows = await this.withReadConnection(async (readConn) => {
      const reader = await readConn.runAndReadAll(sql);
      return reader.getRows();
    });
    const codes: string[] = [];
    for (const row of rows) {
      codes.push(String(row[0]));
    }
    return codes;
  }

  async getLatestMinuteDate(): Promise<string | null> {
    const pattern = `${sqlPath(path.join(DATA_DIR, "minute_5m"))}/*_5m.parquet`;
    try {
      return await this.withReadConnection(async (conn) => {
        const reader = await conn.runAndReadAll(
          `SELECT MAX(day) AS last FROM read_parquet('${pattern}')`
        );
        const rows = reader.getRowObjects() as { last: unknown }[];
        const raw = rows[0]?.last;
        if (raw == null) return null;
        const text = String(raw);
        return text.length >= 10 ? text.slice(0, 10) : text;
      });
    } catch (err) {
      console.error("getLatestMinuteDate failed:", err);
      return null;
    }
  }

  async getMarketBreakdown(): Promise<MarketBreakdown> {
    try {
      return await this.withReadConnection(async (conn) => {
        const reader = await conn.runAndReadAll(
          `SELECT market, COUNT(*) AS n FROM stock_list GROUP BY market`
        );
        const out: MarketBreakdown = { sh: 0, sz: 0, bj: 0 };
        const rows = reader.getRowObjects() as { market: string; n: number }[];
        for (const row of rows) {
          const n = Number(row.n);
          if (row.market === "上交所" || row.market === "SH") out.sh += n;
          else if (row.market === "深交所" || row.market === "SZ") out.sz += n;
          else if (row.market === "北交所" || row.market === "BJ") out.bj += n;
        }
        return out;
      });
    } catch (err) {
      console.error("getMarketBreakdown failed:", err);
      return { sh: 0, sz: 0, bj: 0 };
    }
  }

  /**
   * Latest daily bar date across the whole market. Uses the snapshot meta when
   * available so the dashboard does not rescan 1.2 GB of daily parquet.
   */
  async getLatestDailyDate(): Promise<string | null> {
    const snapshot = await readScreenerSnapshot();
    if (snapshot) {
      if (snapshot.needsRefresh) {
        void ensureScreenerSnapshotFresh("latest-daily-date with stale snapshot");
      }
      return snapshot.meta.latestDate;
    }
    void ensureScreenerSnapshotFresh("latest-daily-date without snapshot");

    await this.ensureReady();
    const dailyGlob = sqlPath(path.join(DATA_DIR, "daily", "[0-9]*.parquet"));
    const rows = await this.withReadConnection(async (conn) => {
      const reader = await conn.runAndReadAll(
        `SELECT CAST(MAX(date) AS VARCHAR) AS last FROM read_parquet('${dailyGlob}')`
      );
      return reader.getRowObjects() as { last?: unknown }[];
    });
    const raw = rows[0]?.last;
    if (raw === null || raw === undefined) return null;
    const text = String(raw);
    return text.length >= 10 ? text.slice(0, 10) : text;
  }

  async getProgress(dir: ProgressDir): Promise<ProgressInfo> {
    await this.ensureReady();
    const dirAbs = path.join(DATA_DIR, dir);
    const progressPath = path.join(dirAbs, "_progress.parquet").replace(/\\/g, "/");

    try {
      await fs.access(path.join(dirAbs, "_progress.parquet"));
    } catch {
      return { done: 0, total: 0, failed: 0, sample: [] };
    }

    // minute_5m/_progress.parquet uses a different schema (code, rows_5m, rows_10m)
    // — no `last_date`, no plain `rows` — so we branch on dir.
    const isMinute5m = dir === "minute_5m";

    const sql = isMinute5m
      ? `
        SELECT
          COUNT(*)::DOUBLE AS done,
          SUM(CASE WHEN rows_5m = 0 AND rows_10m = 0 THEN 1 ELSE 0 END)::DOUBLE AS failed
        FROM read_parquet('${progressPath}')
      `
      : `
        SELECT
          COUNT(*)::DOUBLE AS done,
          SUM(CASE WHEN rows = 0 THEN 1 ELSE 0 END)::DOUBLE AS failed
        FROM read_parquet('${progressPath}')
      `;
    return this.withReadConnection(async (conn) => {
      const result = await conn.run(sql);
      const rows = await result.getRows();
      const done = Number(rows[0]?.[0] ?? 0);
      const failed = Number(rows[0]?.[1] ?? 0);

      const sampleSql = isMinute5m
        ? `
          SELECT code FROM read_parquet('${progressPath}')
          ORDER BY code LIMIT 5
        `
        : `
          SELECT code FROM read_parquet('${progressPath}')
          ORDER BY last_date DESC NULLS LAST LIMIT 5
        `;
      const sampleRes = await conn.run(sampleSql);
      const sampleRows = await sampleRes.getRows();
      const sample = sampleRows.map((r: unknown[]) => String(r[0]));

      const totalReader = await conn.run("SELECT COUNT(*)::DOUBLE FROM stock_list");
      const totalRows = await totalReader.getRows();
      const total = Number(totalRows[0]?.[0] ?? 0);
      return { done, total, failed, sample };
    });
  }

  private async ensureReady(): Promise<void> {
    if (!this.state) await this.init();
  }

  private async ensureReadConnection(slot: string): Promise<DuckDBConnection> {
    const state = this.state!;
    const existing = state.readConnections.get(slot);
    if (existing) return existing;
    let pending = state.connecting.get(slot);
    if (!pending) {
      pending = (async (): Promise<DuckDBConnection> => {
        const conn = await state.instance.connect();
        try {
          // `stock_list` is a regular view in the shared database catalog; the
          // main connection created it during init and every connection to this
          // instance can query it. Re-creating the view here would race with
          // sibling connections (DuckDB catalog write-write conflict).
          const threads = optionalPositiveIntEnv("DUCKDB_THREADS");
          if (threads !== null) await conn.run(`SET threads = ${threads}`);
          const memoryLimit = process.env.DUCKDB_MEMORY_LIMIT?.trim();
          if (memoryLimit && MEMORY_LIMIT_RE.test(memoryLimit)) {
            await conn.run(`SET memory_limit = '${memoryLimit}'`);
          }
          return conn;
        } catch (err) {
          try {
            conn.closeSync();
          } catch (closeErr) {
            console.error("DuckDB read connection cleanup failed:", closeErr);
          }
          throw err;
        }
      })();
      state.connecting.set(slot, pending);
    }
    try {
      const conn = await pending;
      state.readConnections.set(slot, conn);
      return conn;
    } catch (err) {
      state.connecting.delete(slot);
      throw err;
    }
  }

  private async acquireReadSlot(): Promise<string> {
    await this.ensureReady();
    const state = this.state!;
    const idle = state.idleReadSlots.pop();
    if (idle !== undefined) {
      state.busyReadSlots.add(idle);
      return idle;
    }
    // Slots are fixed indices in [0, poolSize). This synchronous reservation is
    // the critical section: concurrent callers can never pick the same slot.
    const poolSize = resolveReadConnectionPoolSize();
    for (let index = 0; index < poolSize; index += 1) {
      const slot = String(index);
      if (state.busyReadSlots.has(slot)) continue;
      state.busyReadSlots.add(slot);
      return slot;
    }
    // Backpressure: wait for a slot to be released rather than unbounded native
    // connection creation or silently sharing one connection across queries.
    return new Promise<string>((resolve) => {
      state.readWaiters.push(resolve);
    });
  }

  private releaseReadSlot(slot: string): void {
    const state = this.state!;
    const waiter = state.readWaiters.shift();
    if (waiter) {
      // Hand the slot straight to the waiter; it stays marked busy.
      waiter(slot);
      return;
    }
    state.busyReadSlots.delete(slot);
    state.idleReadSlots.push(slot);
  }

  /**
   * Execute independent read-only work on a separate connection to the shared
   * in-memory DuckDB instance. `stock_list` is registered for this connection,
   * while legacy per-stock views remain on the original connection. This keeps
   * concurrent screener/dashboard requests from serializing behind one another.
   */
  async withReadConnection<T>(
    work: (conn: DuckDBConnection) => Promise<T>,
  ): Promise<T> {
    const slot = await this.acquireReadSlot();
    try {
      const conn = await this.ensureReadConnection(slot);
      return await work(conn);
    } finally {
      this.releaseReadSlot(slot);
    }
  }

  private dailyViewInflight = new Map<string, Promise<void>>();
  private adjustFactorsInflight = new Map<string, Promise<{ date: string; factor: number }[]>>();

  /** Creates the `daily_<code>` view on first use; subsequent calls are no-ops. */
  private async ensureDailyView(code: string): Promise<void> {
    if (!this.state) throw new Error("DataService not initialized");
    const { conn, registeredDaily } = this.state;

    if (registeredDaily.has(code)) return;
    if (!CODE_RE.test(code)) throw new Error(`invalid code: ${code}`);

    const inflight = this.dailyViewInflight.get(code);
    if (inflight) return inflight;

    const file = path.join(DAILY_DIR, `${code}.parquet`).replace(/\\/g, "/");
    const promise = (async () => {
      await conn.run(
        `CREATE OR REPLACE VIEW daily_${code} AS
         SELECT * FROM read_parquet('${file}')`
      );
      registeredDaily.add(code);
    })().finally(() => {
      this.dailyViewInflight.delete(code);
    });
    this.dailyViewInflight.set(code, promise);
    return promise;
  }

  /**
   * Ensures the adjust factor parquet exists for `code` and returns its rows.
   * If the parquet is missing, spawns the Python helper to fetch from BaoStock.
   * Returns [] if fetch fails (caller should fall back to raw).
   */
  private async ensureAdjustFactors(code: string): Promise<{ date: string; factor: number }[]> {
    if (!this.state) throw new Error("DataService not initialized");
    if (!CODE_RE.test(code)) throw new Error(`invalid code: ${code}`);

    const inflight = this.adjustFactorsInflight.get(code);
    if (inflight) return inflight;

    const promise = this.doEnsureAdjustFactors(code).finally(() => {
      this.adjustFactorsInflight.delete(code);
    });
    this.adjustFactorsInflight.set(code, promise);
    return promise;
  }

  private async doEnsureAdjustFactors(code: string): Promise<{ date: string; factor: number }[]> {
    if (!this.state) throw new Error("DataService not initialized");

    const file = path.join(DATA_DIR, "adjust_factors", `${code}.parquet`);
    const fileForDuck = file.replace(/\\/g, "/");

    if (await this.adjustParquetExists(file)) {
      await this.ensureAdjustFactorsView(code);
      const { conn } = this.state;
      const reader = await conn.runAndReadAll(
        `SELECT date, factor FROM read_parquet('${fileForDuck}') ORDER BY date`
      );
      return (reader.getRowObjects() as Record<string, unknown>[]).map(r => ({
        date: String(r.date).slice(0, 10),
        factor: Number(r.factor)
      }));
    }

    // Not cached — fetch via the Python helper (with the current external proxy).
    const env = await withNetworkProxyEnv({ ...process.env }, "collection");
    const exitCode = await new Promise<number>((resolve) => {
      const proc = spawn(
        resolvePythonBin(),
        ["scripts/fetch_adjust_factors.py", code],
        { cwd: REPO_ROOT, env, windowsHide: true },
      );
      let stderr = "";
      proc.stderr.on("data", d => { stderr += d.toString(); });
      proc.on("error", err => {
        console.error(`adjust factor spawn failed for ${code}: ${err.message}`);
        resolve(1);
      });
      proc.on("close", code2 => {
        if (code2 !== 0) {
          console.error(`adjust factor fetch failed for ${code} (exit ${code2}): ${stderr}`);
        }
        resolve(code2 ?? 1);
      });
    });

    if (exitCode !== 0) return [];

    if (!(await this.adjustParquetExists(file))) {
      console.error(`adjust factor parquet missing after fetch for ${code}`);
      return [];
    }

    await this.ensureAdjustFactorsView(code);
    const { conn } = this.state;
    const reader = await conn.runAndReadAll(
      `SELECT date, factor FROM read_parquet('${fileForDuck}') ORDER BY date`
    );
    return (reader.getRowObjects() as Record<string, unknown>[]).map(r => ({
      date: String(r.date).slice(0, 10),
      factor: Number(r.factor)
    }));
  }

  private async adjustParquetExists(file: string): Promise<boolean> {
    try {
      await fs.access(file);
      return true;
    } catch {
      return false;
    }
  }

  /** Creates the `adjust_factors_<code>` view on first use; subsequent calls are no-ops. */
  private async ensureAdjustFactorsView(code: string): Promise<void> {
    if (!this.state) throw new Error("DataService not initialized");
    const { conn, registeredAdjust } = this.state;

    if (registeredAdjust.has(code)) return;
    if (!CODE_RE.test(code)) throw new Error(`invalid code: ${code}`);

    const file = path.join(DATA_DIR, "adjust_factors", `${code}.parquet`).replace(/\\/g, "/");
    await conn.run(
      `CREATE OR REPLACE VIEW adjust_factors_${code} AS
       SELECT date, factor FROM read_parquet('${file}')`
    );
    registeredAdjust.add(code);
  }
}

export const dataService = DataService.getInstance();
