/**
 * Filesystem / DuckDB source scanners used by the admin initialization page.
 *
 * Everything here is read-only: it inspects `data/` and the seed snapshot
 * directory to report what can be seeded and to feed the seed steps in
 * `init-seed-steps.ts`. Missing files never throw; they surface as warnings
 * so the admin page can still render.
 */
import { promises as fs, type Dirent } from "fs";
import path from "path";
import { DuckDBInstance } from "@duckdb/node-api";
import {
  BACKTEST_STRATEGIES,
  buildFeatureImportanceJson,
  normalizeCode,
  parseBacktestCreatedAt,
  parseStockNameMap,
  parseVersionTrainDate,
  resolveWeekStart,
  type BacktestStrategy,
} from "@/lib/init-seed-calc";
import { APP_ROOT, DATA_DIR as APP_DATA_DIR } from "@/lib/app-paths";

export const REPO_ROOT = APP_ROOT;
export const DATA_DIR = APP_DATA_DIR;
export const FACTOR_MODELS_DIR = path.join(DATA_DIR, "factor_models");
export const DAILY_DIR = path.join(DATA_DIR, "daily");
export const BACKTEST_DIR = path.join(DATA_DIR, "factors", "backtest");
export const STOCK_LIST_CSV = path.join(DATA_DIR, "stock_list.csv");

const MODEL_METRICS_SUFFIX = "_metrics.json";
const MODEL_VERSION_RE = /^v\d{14}$/;
const MEMORY_LIMIT_RE = /^\d+(\.\d+)?\s*(B|KB|MB|GB|TB)$/i;
const UNIVERSE_SIZE = 1000;
const UNIVERSE_WINDOW_DAYS = 20;

export function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function toUnixPath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalPositiveIntEnv(name: string, max = 64): number | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return Math.min(max, Math.round(parsed));
}

async function safeReaddir(
  dir: string,
  warnings: string[],
  label: string,
): Promise<Dirent[]> {
  try {
    return await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      warnings.push(`${label} 目录不存在：${toUnixPath(dir)}`);
    } else {
      warnings.push(`无法读取${label}目录 ${toUnixPath(dir)}：${describeError(err)}`);
    }
    return [];
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Model artifacts (data/factor_models/v*_metrics.json)
// ---------------------------------------------------------------------------

export interface ModelMetricsEntry {
  version: string;
  trainStart: string;
  trainEnd: string;
  trainDate: string;
  accuracy: number | null;
  macroF1: number | null;
  featureImportance: string | null;
  artifactPath: string;
  isActive: number;
  sourceFile: string;
  hasArtifactFile: boolean;
}

function readOptionalNumberField(
  record: Record<string, unknown>,
  key: string,
  context: string,
): number | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${context}: 字段 "${key}" 必须是有限数字`);
  }
  return value;
}

function parseModelMetrics(
  raw: unknown,
  version: string,
  sourceFile: string,
): Omit<ModelMetricsEntry, "hasArtifactFile"> {
  const context = `模型指标文件 ${sourceFile}`;
  if (!isRecord(raw)) throw new Error(`${context}: 顶层必须是 JSON 对象`);

  const trainStart = raw.train_start;
  const trainEnd = raw.train_end;
  if (typeof trainStart !== "string" || !trainStart.trim()) {
    throw new Error(`${context}: 缺少 train_start`);
  }
  if (typeof trainEnd !== "string" || !trainEnd.trim()) {
    throw new Error(`${context}: 缺少 train_end`);
  }

  let accuracy: number | null = null;
  let macroF1: number | null = null;
  const lgb = raw.lgb;
  if (lgb !== undefined && lgb !== null) {
    if (!isRecord(lgb)) throw new Error(`${context}: "lgb" 必须是对象`);
    accuracy = readOptionalNumberField(lgb, "accuracy", context);
    macroF1 = readOptionalNumberField(lgb, "macro_f1", context);
  }

  return {
    version,
    trainStart: trainStart.trim(),
    trainEnd: trainEnd.trim(),
    trainDate: parseVersionTrainDate(version) ?? trainEnd.trim(),
    accuracy,
    macroF1,
    featureImportance: buildFeatureImportanceJson(raw.top_features),
    artifactPath: toUnixPath(path.join(FACTOR_MODELS_DIR, `${version}.cbm`)),
    isActive: 0,
    sourceFile,
  };
}

/**
 * Parse every `<version>_metrics.json` sidecar under data/factor_models.
 * Results are sorted ascending by version and the newest entry is marked
 * active (isActive = 1), mirroring train.py's promote-latest behaviour.
 */
export async function loadModelMetrics(
  warnings: string[],
): Promise<ModelMetricsEntry[]> {
  const entries = await safeReaddir(FACTOR_MODELS_DIR, warnings, "模型产物");
  const sidecars = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(MODEL_METRICS_SUFFIX))
    .map((entry) => entry.name)
    .sort();

  const parsed: ModelMetricsEntry[] = [];
  for (const fileName of sidecars) {
    const version = fileName.slice(0, -MODEL_METRICS_SUFFIX.length);
    if (!MODEL_VERSION_RE.test(version)) {
      warnings.push(`忽略命名不规范的模型指标文件：${fileName}`);
      continue;
    }
    const filePath = path.join(FACTOR_MODELS_DIR, fileName);
    try {
      const text = await fs.readFile(filePath, "utf-8");
      const entry = parseModelMetrics(JSON.parse(text) as unknown, version, fileName);
      parsed.push({
        ...entry,
        hasArtifactFile: await fileExists(path.join(FACTOR_MODELS_DIR, `${version}.cbm`)),
      });
    } catch (err) {
      warnings.push(`无法解析${fileName}：${describeError(err)}`);
    }
  }

  parsed.sort((left, right) => left.version.localeCompare(right.version));
  const latest = parsed.at(-1);
  for (const entry of parsed) {
    entry.isActive = latest && entry.version === latest.version ? 1 : 0;
    if (!entry.hasArtifactFile) {
      warnings.push(`模型文件缺失：${entry.version}.cbm`);
    }
  }
  return parsed;
}

// ---------------------------------------------------------------------------
// Daily parquet files + stock names
// ---------------------------------------------------------------------------

export async function listDailyParquetFiles(warnings: string[]): Promise<string[]> {
  const entries = await safeReaddir(DAILY_DIR, warnings, "日线数据");
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".parquet") &&
        !entry.name.startsWith("_") &&
        !entry.name.startsWith("."),
    )
    .map((entry) => toUnixPath(path.join(DAILY_DIR, entry.name)))
    .sort();
}

export async function loadStockNameMap(
  warnings: string[],
): Promise<Map<string, string>> {
  try {
    const csv = await fs.readFile(STOCK_LIST_CSV, "utf-8");
    return parseStockNameMap(csv);
  } catch (err) {
    warnings.push(`无法读取股票名称表 ${toUnixPath(STOCK_LIST_CSV)}：${describeError(err)}`);
    return new Map();
  }
}

// ---------------------------------------------------------------------------
// Backtest directories (data/factors/backtest/bt_*)
// ---------------------------------------------------------------------------

export interface BacktestStrategySource {
  strategy: BacktestStrategy;
  detailPath: string;
  tradesPath: string;
}

export interface BacktestDirSource {
  dirName: string;
  createdAt: Date;
  strategies: BacktestStrategySource[];
}

export async function loadBacktestSources(
  warnings: string[],
): Promise<BacktestDirSource[]> {
  const rootEntries = await safeReaddir(BACKTEST_DIR, warnings, "回测结果");
  const dirNames = rootEntries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith("bt_"))
    .map((entry) => entry.name)
    .sort();

  const sources: BacktestDirSource[] = [];
  for (const dirName of dirNames) {
    const dirPath = path.join(BACKTEST_DIR, dirName);
    const fileEntries = await safeReaddir(dirPath, warnings, `回测目录 ${dirName}`);
    const fileNames = new Set(
      fileEntries.filter((entry) => entry.isFile()).map((entry) => entry.name),
    );

    const strategies: BacktestStrategySource[] = [];
    for (const strategy of BACKTEST_STRATEGIES) {
      const detailName = `${strategy}.parquet`;
      const tradesName = `${strategy}_trades.parquet`;
      if (!fileNames.has(detailName) || !fileNames.has(tradesName)) continue;
      strategies.push({
        strategy,
        detailPath: toUnixPath(path.join(dirPath, detailName)),
        tradesPath: toUnixPath(path.join(dirPath, tradesName)),
      });
    }
    if (strategies.length === 0) continue;

    let createdAt = parseBacktestCreatedAt(dirName);
    if (!createdAt) {
      try {
        const stat = await fs.stat(dirPath);
        createdAt = stat.mtime;
        warnings.push(`回测目录 ${dirName} 名称无法解析时间，改用目录修改时间`);
      } catch (err) {
        warnings.push(`无法读取回测目录 ${dirName} 时间：${describeError(err)}`);
        continue;
      }
    }
    sources.push({ dirName, createdAt, strategies });
  }
  return sources;
}

// ---------------------------------------------------------------------------
// Stock universe (DuckDB over data/daily/*.parquet)
// ---------------------------------------------------------------------------

export interface UniverseRow {
  weekStart: string;
  code: string;
  name: string;
  avgAmt20d: number;
  rankInUniverse: number;
}

function sqlStringList(files: string[]): string {
  return files.map((file) => `'${file.replace(/'/g, "''")}'`).join(",");
}

const UNIVERSE_SQL_TAIL = `
WITH src AS (
  SELECT filename, code, close, volume, file_row_number,
         row_number() OVER (PARTITION BY filename ORDER BY file_row_number DESC) AS rn
  FROM read_parquet([__FILES__], union_by_name = true, filename = true, file_row_number = true)
),
tail20 AS (
  SELECT filename, code, close, volume, file_row_number
  FROM src WHERE rn <= __WINDOW__
)
SELECT
  filename,
  COUNT(*) AS row_count,
  AVG(close * volume) AS avg_amt,
  arg_max(code, file_row_number) AS code
FROM tail20
GROUP BY filename
HAVING COUNT(*) = __WINDOW__ AND AVG(close * volume) IS NOT NULL
`;

/**
 * Rebuilds universe.py's Top 1000 by 20-day average turnover using DuckDB.
 * Each parquet's last 20 physical rows are used (mirroring pandas ``.tail(20)``)
 * and the stock code is taken from that file's last row.
 */
export async function computeStockUniverse(
  warnings: string[],
): Promise<UniverseRow[]> {
  const files = await listDailyParquetFiles(warnings);
  if (files.length === 0) {
    warnings.push("未找到可用的日线 parquet 文件，无法计算股票池");
    return [];
  }
  const nameMap = await loadStockNameMap(warnings);
  const weekStart = resolveWeekStart(new Date());

  const instance = await DuckDBInstance.create();
  try {
    const conn = await instance.connect();
    try {
      const threads = optionalPositiveIntEnv("DUCKDB_THREADS");
      if (threads !== null) await conn.run(`SET threads = ${threads}`);
      const memoryLimit = process.env.DUCKDB_MEMORY_LIMIT?.trim();
      if (memoryLimit && MEMORY_LIMIT_RE.test(memoryLimit)) {
        await conn.run(`SET memory_limit = '${memoryLimit}'`);
      }
      const sql = UNIVERSE_SQL_TAIL.replace("__FILES__", sqlStringList(files)).replace(
        /__WINDOW__/g,
        String(UNIVERSE_WINDOW_DAYS),
      );
      const reader = await conn.runAndReadAll(sql);
      const records = reader.getRowObjects() as Array<Record<string, unknown>>;

      const ranked: Array<{ code: string; name: string; avgAmt20d: number }> = [];
      for (const record of records) {
        const rawCode = record.code;
        if (rawCode === null || rawCode === undefined) continue;
        const code = normalizeCode(String(rawCode));
        if (!/^\d{6}$/.test(code)) continue;
        const avgAmt20d = Number(record.avg_amt);
        if (!Number.isFinite(avgAmt20d)) continue;
        ranked.push({ code, name: nameMap.get(code) ?? "", avgAmt20d });
      }
      ranked.sort((left, right) => right.avgAmt20d - left.avgAmt20d);

      const byCode = new Map<string, UniverseRow>();
      ranked.slice(0, UNIVERSE_SIZE).forEach((item, index) => {
        byCode.set(item.code, {
          weekStart,
          code: item.code,
          name: item.name,
          avgAmt20d: item.avgAmt20d,
          rankInUniverse: index + 1,
        });
      });
      return Array.from(byCode.values());
    } finally {
      conn.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}
