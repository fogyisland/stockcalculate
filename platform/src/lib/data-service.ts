import { promises as fs } from "fs";
import path from "path";
import { DuckDBInstance } from "@duckdb/node-api";

const DATA_DIR = path.resolve(process.cwd(), "..", "data");
const STOCK_LIST_PATH = path.join(DATA_DIR, "stock_list.parquet");
const DAILY_DIR = path.join(DATA_DIR, "daily");

export interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

interface DataServiceInternal {
  instance: DuckDBInstance;
  conn: any;
  dailyFiles: Set<string>;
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
          dailyFiles.add(entry.replace(".parquet", ""));
        }
      }
    } catch (e) {
      console.warn("daily dir not found:", DAILY_DIR);
    }

    this.state = { instance, conn, dailyFiles };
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
    if (typeof nanos === "bigint" || typeof nanos === "number") {
      return new Date(Number(nanos) / 1_000_000).toISOString().slice(0, 10);
    }
    return "";
  }

  hasDaily(code: string): boolean {
    return this.state?.dailyFiles.has(code) ?? false;
  }
}

export const dataService = DataService.getInstance();
