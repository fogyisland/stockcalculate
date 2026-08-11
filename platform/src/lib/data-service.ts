import { promises as fs } from "fs";
import { spawn } from "child_process";
import path from "path";
import { DuckDBInstance } from "@duckdb/node-api";

const DATA_DIR = path.resolve(process.cwd(), "..", "data");
const STOCK_LIST_PATH = path.join(DATA_DIR, "stock_list.parquet");
const DAILY_DIR = path.join(DATA_DIR, "daily");

/** A股 codes are always 6 digits; used to keep interpolated view names safe. */
const CODE_RE = /^\d{6}$/;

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

interface DataServiceInternal {
  instance: DuckDBInstance;
  conn: any;
  dailyFiles: Set<string>;
  /** Codes for which a `daily_<code>` view has already been created on `conn`. */
  registeredDaily: Set<string>;
  /** Codes for which an `adjust_factors_<code>` view has already been created on `conn`. */
  registeredAdjust: Set<string>;
  /** Keys ("<period>_<code>") for which a `minute_<period>m_<code>` view has been created. */
  registeredMinute: Set<string>;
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

  async init(): Promise<void> {
    if (this.state) return;

    const cached = (globalThis as any).__dataServiceState as DataServiceInternal | undefined;
    if (cached) {
      this.state = cached;
      return;
    }

    const instance = await DuckDBInstance.create();
    const conn = await instance.connect();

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
    } catch (e) {
      console.warn("daily dir not found:", DAILY_DIR);
    }

    this.state = {
      instance,
      conn,
      dailyFiles,
      registeredDaily: new Set<string>(),
      registeredAdjust: new Set<string>(),
      registeredMinute: new Set<string>()
    };
    (globalThis as any).__dataServiceState = this.state;
    console.log(`DataService.init done: stock_list + ${dailyFiles.size} daily files cached`);
  }

  async getStock(code: string): Promise<Stock | null> {
    await this.init();
    if (!this.state) throw new Error("DataService not initialized");
    const { conn } = this.state;

    const reader = await conn.runAndReadAll(
      `SELECT code, name, market, industry, list_date, status
       FROM stock_list WHERE code = $1 LIMIT 1`,
      [code]
    );
    const rows = reader.getRowObjects() as any[];
    if (rows.length === 0) return null;
    const r = rows[0];
    return {
      code: r.code,
      name: r.name,
      market: this.normalizeMarket(r.market),
      industry: r.industry,
      list_date: this.normalizeDate(r.list_date),
      status: r.status
    };
  }

  async listStocks(filter: ListStocksFilter): Promise<ListStocksResult> {
    await this.init();
    if (!this.state) throw new Error("DataService not initialized");
    const { conn } = this.state;

    const conditions: string[] = [];
    const params: any[] = [];
    if (filter.market) {
      // Parquet stores Chinese market names ("上交所"...), while the API/UI uses
      // the canonical "SH"/"SZ"/"BJ" codes. Match either form so the filter works
      // regardless of how the source data was generated.
      conditions.push(`market IN ($${params.length + 1}, $${params.length + 2})`);
      params.push(filter.market, this.toRawMarket(filter.market));
    }
    if (filter.q) {
      conditions.push(`(code LIKE $${params.length + 1} OR name LIKE $${params.length + 2})`);
      params.push(`%${filter.q}%`, `%${filter.q}%`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
    const offset = (filter.page - 1) * filter.pageSize;

    const totalReader = await conn.runAndReadAll(
      `SELECT COUNT(*) AS n FROM stock_list ${where}`,
      params
    );
    const total = Number((totalReader.getRowObjects() as any[])[0].n);

    const pageReader = await conn.runAndReadAll(
      `SELECT code, name, market, industry, list_date, status
       FROM stock_list ${where}
       ORDER BY code
       LIMIT ${filter.pageSize} OFFSET ${offset}`,
      params
    );

    const items = (pageReader.getRowObjects() as any[]).map(r => ({
      code: r.code,
      name: r.name,
      market: this.normalizeMarket(r.market),
      industry: r.industry,
      list_date: this.normalizeDate(r.list_date),
      status: r.status
    }));

    return { items, total };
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
    const nanos = (raw as any)?.nanos;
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
    const { conn } = this.state;

    if (!this.hasDaily(code)) return [];

    await this.ensureDailyView(code);

    const conditions: string[] = ["1=1"];
    const params: any[] = [];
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
        return (reader.getRowObjects() as any[]).map(r => {
          const cur = Number(r.cur);
          const ratio = opts.adjust === "qfq" ? latestFactor / cur : cur;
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

    const reader = await conn.runAndReadAll(
      `SELECT date, open, high, low, close, volume, amount
       FROM daily_${code} ${where}
       ORDER BY date`,
      params
    );

    return (reader.getRowObjects() as any[]).map(r => ({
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
    const { conn } = this.state;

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

    const viewName = `minute_${period}m_${code}`;
    const cacheKey = `${period}_${code}`;
    if (!this.state.registeredMinute.has(cacheKey)) {
      await conn.run(
        `CREATE OR REPLACE VIEW ${viewName} AS
         SELECT * FROM read_parquet('${file.replace(/\\/g, "/")}')`
      );
      this.state.registeredMinute.add(cacheKey);
    }

    const conditions: string[] = [];
    const params: any[] = [];
    if (date) {
      // The `day` column is a string like "2026-06-11 11:25:00", so we compare
      // by substring on the date prefix. This avoids depending on implicit
      // string-to-timestamp casting across DuckDB versions.
      conditions.push(`day LIKE $${params.length + 1}`);
      params.push(`${date}%`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";

    const reader = await conn.runAndReadAll(
      `SELECT day, open, high, low, close, volume, amount
       FROM ${viewName} ${where}
       ORDER BY day`,
      params
    );

    return (reader.getRowObjects() as any[]).map(r => ({
      datetime: String(r.day),
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
      amount: Number(r.amount)
    }));
  }

  async getProgress(dir: ProgressDir): Promise<ProgressInfo> {
    await this.ensureReady();
    const dirAbs = path.join(DATA_DIR, dir);
    const progressPath = path.join(dirAbs, "_progress.parquet").replace(/\\/g, "/");

    try {
      await (fs as any).access(path.join(dirAbs, "_progress.parquet"));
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
    const result = await this.state!.conn.run(sql);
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
    const sampleRes = await this.state!.conn.run(sampleSql);
    const sampleRows = await sampleRes.getRows();
    const sample = sampleRows.map((r: unknown[]) => String(r[0]));

    const total = await this.listStocksTotal();
    return { done, total, failed, sample };
  }

  private async ensureReady(): Promise<void> {
    if (!this.state) await this.init();
  }

  private async listStocksTotal(): Promise<number> {
    await this.ensureReady();
    const r = await this.state!.conn.run("SELECT COUNT(*)::DOUBLE FROM stock_list");
    const rows = await r.getRows();
    return Number(rows[0]?.[0] ?? 0);
  }

  /** Creates the `daily_<code>` view on first use; subsequent calls are no-ops. */
  private async ensureDailyView(code: string): Promise<void> {
    if (!this.state) throw new Error("DataService not initialized");
    const { conn, registeredDaily } = this.state;

    if (registeredDaily.has(code)) return;
    if (!CODE_RE.test(code)) throw new Error(`invalid code: ${code}`);

    const file = path.join(DAILY_DIR, `${code}.parquet`).replace(/\\/g, "/");
    await conn.run(
      `CREATE OR REPLACE VIEW daily_${code} AS
       SELECT * FROM read_parquet('${file}')`
    );
    registeredDaily.add(code);
  }

  /**
   * Ensures the adjust factor parquet exists for `code` and returns its rows.
   * If the parquet is missing, spawns the Python helper to fetch from BaoStock.
   * Returns [] if fetch fails (caller should fall back to raw).
   */
  private async ensureAdjustFactors(code: string): Promise<{ date: string; factor: number }[]> {
    if (!this.state) throw new Error("DataService not initialized");
    if (!CODE_RE.test(code)) throw new Error(`invalid code: ${code}`);

    const file = path.join(DATA_DIR, "adjust_factors", `${code}.parquet`);
    const fileForDuck = file.replace(/\\/g, "/");

    if (await this.adjustParquetExists(file)) {
      await this.ensureAdjustFactorsView(code);
      const { conn } = this.state;
      const reader = await conn.runAndReadAll(
        `SELECT date, factor FROM read_parquet('${fileForDuck}') ORDER BY date`
      );
      return (reader.getRowObjects() as any[]).map(r => ({
        date: String(r.date).slice(0, 10),
        factor: Number(r.factor)
      }));
    }

    // Not cached — fetch via the Python helper.
    const exitCode = await new Promise<number>((resolve) => {
      const proc = spawn("python", ["scripts/fetch_adjust_factors.py", code], {
        cwd: path.resolve(process.cwd(), "..")
      });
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
    return (reader.getRowObjects() as any[]).map(r => ({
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
