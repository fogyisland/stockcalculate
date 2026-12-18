/**
 * Pure helpers for the database initialization feature. Kept free of Prisma /
 * filesystem / DuckDB imports so they can be unit-tested directly.
 */

export const BACKTEST_STRATEGIES = [
  "topN_5_strong",
  "topN_20_strong",
  "topN_50_strong",
  "threshold_strong",
  "long_short_top10",
] as const;

export type BacktestStrategy = (typeof BACKTEST_STRATEGIES)[number];

export interface BacktestTrade {
  ret: number;
  predClass: string | null;
}

export interface BacktestMetrics {
  totalReturn: number;
  sharpe: number;
  maxDrawdown: number;
  winRate: number;
  hitRate: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Mirrors ``_metrics`` in scripts/factor_pipeline/backtest.py so restored
 * BacktestRun rows match what the Python pipeline would have written.
 */
export function computeBacktestMetrics(
  dailyPnl: number[],
  trades: BacktestTrade[],
): BacktestMetrics {
  if (dailyPnl.length === 0) {
    return { totalReturn: 0, sharpe: 0, maxDrawdown: 0, winRate: 0, hitRate: 0 };
  }
  for (const pnl of dailyPnl) {
    if (!Number.isFinite(pnl)) {
      throw new Error("dailyPnl contains a non-finite value");
    }
  }
  for (const trade of trades) {
    if (!Number.isFinite(trade.ret)) {
      throw new Error("trade return contains a non-finite value");
    }
  }

  let equity = 1;
  let runningMax = 1;
  let maxDrawdown = 0;
  for (const pnl of dailyPnl) {
    equity *= 1 + pnl;
    if (equity > runningMax) runningMax = equity;
    const drawdown = equity / runningMax - 1;
    if (drawdown < maxDrawdown) maxDrawdown = drawdown;
  }
  const totalReturn = equity - 1;

  let sharpe = 0;
  if (dailyPnl.length >= 2) {
    const mean = dailyPnl.reduce((sum, value) => sum + value, 0) / dailyPnl.length;
    const variance =
      dailyPnl.reduce((sum, value) => sum + (value - mean) ** 2, 0) / dailyPnl.length;
    const std = Math.sqrt(variance);
    if (std > 0) {
      sharpe = (mean / std) * Math.sqrt(252);
    }
  }

  const tradeCount = trades.length;
  const wins = trades.filter((trade) => trade.ret > 0).length;
  const winRate = tradeCount > 0 ? wins / tradeCount : 0;
  const strongTrades = trades.filter((trade) => trade.predClass === "strong");
  const strongHits = strongTrades.filter((trade) => trade.ret > 0.03).length;
  const hitRate = strongTrades.length > 0 ? strongHits / strongTrades.length : 0;

  return { totalReturn, sharpe, maxDrawdown, winRate, hitRate };
}

/** Mirrors ``_bare_code`` in universe.py / backtest.py. */
export function normalizeCode(rawCode: string): string {
  const trimmed = rawCode.trim();
  const last = trimmed.includes(".")
    ? trimmed.slice(trimmed.lastIndexOf(".") + 1)
    : trimmed;
  const stripped = last.replace(/^[a-zA-Z]+/, "");
  if (/^\d{1,6}$/.test(stripped)) return stripped.padStart(6, "0");
  return trimmed;
}

/** Local-time Monday of the week as YYYY-MM-DD (same convention as universe.py). */
export function resolveWeekStart(date: Date): string {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const weekday = day.getDay();
  const offset = weekday === 0 ? -6 : 1 - weekday;
  day.setDate(day.getDate() + offset);
  const year = String(day.getFullYear());
  const month = String(day.getMonth() + 1).padStart(2, "0");
  const dayOfMonth = String(day.getDate()).padStart(2, "0");
  return `${year}-${month}-${dayOfMonth}`;
}

/** Parse a single CSV row, honouring double-quoted fields and escaped quotes. */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (inQuotes) {
      if (char === '"') {
        if (line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

/** Parse data/stock_list.csv into a {6-digit code -> short name} map. */
export function parseStockNameMap(csv: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines.length === 0) return map;
  const header = parseCsvLine(lines[0]).map((column) => column.trim());
  const codeIndex = header.indexOf("code");
  const nameIndex = header.indexOf("name");
  if (codeIndex < 0 || nameIndex < 0) {
    throw new Error("stock_list.csv is missing required code/name columns");
  }
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    const columns = parseCsvLine(line);
    const code = (columns[codeIndex] ?? "").trim();
    const name = (columns[nameIndex] ?? "").trim();
    if (code) map.set(code, name);
  }
  return map;
}

/**
 * Normalise top_features from the model metrics sidecar into the compact
 * JSON stored in ModelArtifact.featureImportance (VARCHAR(191)). Drops
 * trailing features until the payload fits rather than cutting mid-JSON.
 */
export function buildFeatureImportanceJson(raw: unknown, maxLength = 191): string | null {
  if (!Array.isArray(raw)) return null;
  const entries: Array<{ n: string; i: number }> = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const name = item.n;
    const importance = item.i;
    if (
      typeof name === "string" &&
      name.trim().length > 0 &&
      typeof importance === "number" &&
      Number.isFinite(importance)
    ) {
      entries.push({
        n: name.trim(),
        i: Math.round(importance * 10000) / 10000,
      });
    }
  }
  const limited = entries.slice(0, 5);
  while (limited.length > 0) {
    const json = JSON.stringify(limited);
    if (json.length <= maxLength) return json;
    limited.pop();
  }
  return null;
}

/** v20260815160203 -> 20260815; returns null when the version is non-standard. */
export function parseVersionTrainDate(version: string): string | null {
  const match = /^v(\d{8})\d{6}$/.exec(version.trim());
  return match ? match[1] : null;
}

/**
 * v20260815160203 -> 2026-08-15 16:02:03 (local time).
 * The full timestamp is what lets us tell which model was the active one
 * when a historical backtest run was produced.
 */
export function parseVersionTimestamp(version: string): Date | null {
  const match = /^v(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(version.trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

/** bt_20260815162444_7e9563 -> local Date(2026-08-15 16:24:44). */
export function parseBacktestCreatedAt(dirName: string): Date | null {
  const match = /^bt_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_/.exec(dirName);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  const date = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  if (Number.isNaN(date.getTime())) return null;
  if (
    date.getFullYear() !== Number(year) ||
    date.getMonth() !== Number(month) - 1 ||
    date.getDate() !== Number(day)
  ) {
    return null;
  }
  return date;
}

/**
 * Parse a MySQL DATETIME literal (returned by PyMySQL as naive ISO text) as
 * UTC, matching how Prisma reads/writes DATETIME values. Normalises extra
 * fractional digits to milliseconds because ECMAScript ISO parsing expects 3.
 */
export function parseDbDateTime(raw: string): Date {
  let text = raw.trim().replace(" ", "T");
  if (!/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) text += "Z";
  text = text.replace(/(\.\d{3})\d+/, "$1");
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`invalid datetime value: ${raw}`);
  }
  return date;
}
