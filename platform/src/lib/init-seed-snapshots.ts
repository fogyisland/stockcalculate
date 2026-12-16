/**
 * Seed-snapshot support for the admin initialization page.
 *
 * Collected MySQL rows that have no file-based source in data/ (announcements,
 * regulatory events, market sentiment, daily factor values) are exported by
 * scripts/export_seed_snapshots.py into gzipped JSON under
 * platform/prisma/seed-snapshots/. This module validates those snapshots and
 * restores missing rows via INSERT IGNORE (Prisma skipDuplicates), so reruns
 * are idempotent and existing rows are never overwritten.
 */
import { promises as fs } from "fs";
import path from "path";
import { gunzipSync } from "zlib";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { parseDbDateTime } from "@/lib/init-seed-calc";
import type { SeedStepOutcome, SnapshotRowCounts } from "@/lib/init-seed-types";

const REPO_ROOT = path.resolve(process.cwd(), "..");
const SNAPSHOT_DIR = path.join(REPO_ROOT, "platform", "prisma", "seed-snapshots");

const SNAPSHOT_FILES = {
  announcements: "announcements.json.gz",
  regulatoryEvents: "regulatory-events.json.gz",
  marketSentiment: "market-sentiment-daily.json.gz",
  dailyFactors: "daily-factors.json.gz",
} as const;

interface SnapshotBundle {
  announcements: Prisma.AnnouncementCreateManyInput[];
  regulatoryEvents: Prisma.RegulatoryEventCreateManyInput[];
  marketSentiment: Prisma.MarketSentimentDailyCreateManyInput[];
  dailyFactors: Prisma.DailyFactorCreateManyInput[];
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireString(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${context}: missing string field "${key}"`);
  }
  return value;
}

function optionalString(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new Error(`${context}: field "${key}" must be a string or null`);
  }
  return value;
}

function optionalNumber(
  record: Record<string, unknown>,
  key: string,
  context: string,
): number | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${context}: field "${key}" must be a finite number or null`);
  }
  return value;
}

function optionalInt(
  record: Record<string, unknown>,
  key: string,
  context: string,
): number | null {
  const value = optionalNumber(record, key, context);
  if (value === null) return null;
  if (!Number.isInteger(value)) {
    throw new Error(`${context}: field "${key}" must be an integer or null`);
  }
  return value;
}

function optionalBooleanNumber(
  record: Record<string, unknown>,
  key: string,
  context: string,
): boolean {
  const value = record[key];
  if (value === true || value === 1) return true;
  if (value === false || value === 0 || value === null || value === undefined) {
    return false;
  }
  throw new Error(`${context}: field "${key}" must be boolean/0/1`);
}

async function readGzipJsonArray(filePath: string): Promise<unknown[]> {
  const baseName = path.basename(filePath);
  let compressed: Buffer;
  try {
    compressed = await fs.readFile(filePath);
  } catch (err) {
    throw new Error(`无法读取种子快照 ${baseName}：${describeError(err)}`);
  }
  let text: string;
  try {
    text = gunzipSync(compressed).toString("utf8");
  } catch (err) {
    throw new Error(`解压种子快照 ${baseName} 失败：${describeError(err)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`解析种子快照 ${baseName} 失败：${describeError(err)}`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`种子快照 ${baseName} 必须是数组`);
  }
  return parsed;
}

function toAnnouncement(
  raw: unknown,
  context: string,
): Prisma.AnnouncementCreateManyInput {
  if (!isRecord(raw)) throw new Error(`${context}: row must be an object`);
  return {
    annId: requireString(raw, "annId", context),
    code: requireString(raw, "code", context),
    annTime: requireString(raw, "annTime", context),
    annType: requireString(raw, "annType", context),
    title: optionalString(raw, "title", context),
    summary: optionalString(raw, "summary", context),
    sentimentImpact: optionalString(raw, "sentimentImpact", context),
    timeImputed: optionalBooleanNumber(raw, "timeImputed", context),
    createdAt: parseDbDateTime(requireString(raw, "createdAt", context)),
  };
}

function toRegulatoryEvent(
  raw: unknown,
  context: string,
): Prisma.RegulatoryEventCreateManyInput {
  if (!isRecord(raw)) throw new Error(`${context}: row must be an object`);
  return {
    eventId: requireString(raw, "eventId", context),
    code: optionalString(raw, "code", context),
    eventType: requireString(raw, "eventType", context),
    eventDate: requireString(raw, "eventDate", context),
    description: optionalString(raw, "description", context),
    source: optionalString(raw, "source", context),
    createdAt: parseDbDateTime(requireString(raw, "createdAt", context)),
  };
}

function toMarketSentiment(
  raw: unknown,
  context: string,
): Prisma.MarketSentimentDailyCreateManyInput {
  if (!isRecord(raw)) throw new Error(`${context}: row must be an object`);
  return {
    tradeDate: requireString(raw, "tradeDate", context),
    limitUpCount: optionalInt(raw, "limitUpCount", context),
    limitDownCount: optionalInt(raw, "limitDownCount", context),
    consecutiveMax: optionalInt(raw, "consecutiveMax", context),
    blastRate: optionalNumber(raw, "blastRate", context),
    yesterdayLuAvgRet: optionalNumber(raw, "yesterdayLuAvgRet", context),
    monitorListCount: optionalInt(raw, "monitorListCount", context),
    createdAt: parseDbDateTime(requireString(raw, "createdAt", context)),
  };
}

function toDailyFactor(
  raw: unknown,
  context: string,
): Prisma.DailyFactorCreateManyInput {
  if (!isRecord(raw)) throw new Error(`${context}: row must be an object`);
  return {
    tradeDate: requireString(raw, "tradeDate", context),
    code: requireString(raw, "code", context),
    factorName: requireString(raw, "factorName", context),
    factorValue: optionalNumber(raw, "factorValue", context),
    factorZscore: optionalNumber(raw, "factorZscore", context),
  };
}

async function loadSnapshotBundle(): Promise<SnapshotBundle> {
  const [announcementsRaw, regulatoryRaw, sentimentRaw, factorsRaw] =
    await Promise.all([
      readGzipJsonArray(path.join(SNAPSHOT_DIR, SNAPSHOT_FILES.announcements)),
      readGzipJsonArray(path.join(SNAPSHOT_DIR, SNAPSHOT_FILES.regulatoryEvents)),
      readGzipJsonArray(path.join(SNAPSHOT_DIR, SNAPSHOT_FILES.marketSentiment)),
      readGzipJsonArray(path.join(SNAPSHOT_DIR, SNAPSHOT_FILES.dailyFactors)),
    ]);
  return {
    announcements: announcementsRaw.map((row, index) =>
      toAnnouncement(row, `${SNAPSHOT_FILES.announcements}[${index}]`),
    ),
    regulatoryEvents: regulatoryRaw.map((row, index) =>
      toRegulatoryEvent(row, `${SNAPSHOT_FILES.regulatoryEvents}[${index}]`),
    ),
    marketSentiment: sentimentRaw.map((row, index) =>
      toMarketSentiment(row, `${SNAPSHOT_FILES.marketSentiment}[${index}]`),
    ),
    dailyFactors: factorsRaw.map((row, index) =>
      toDailyFactor(row, `${SNAPSHOT_FILES.dailyFactors}[${index}]`),
    ),
  };
}

async function countSnapshotFile(
  fileName: string,
  warnings: string[],
): Promise<number> {
  try {
    const rows = await readGzipJsonArray(path.join(SNAPSHOT_DIR, fileName));
    return rows.length;
  } catch (err) {
    warnings.push(`无法读取种子快照 ${fileName}：${describeError(err)}`);
    return 0;
  }
}

/** Read-only row counts for GET /api/admin/init (never throws on bad files). */
export async function scanSnapshotCounts(
  warnings: string[],
): Promise<SnapshotRowCounts> {
  const [announcements, regulatoryEvents, marketSentiment, dailyFactors] =
    await Promise.all([
      countSnapshotFile(SNAPSHOT_FILES.announcements, warnings),
      countSnapshotFile(SNAPSHOT_FILES.regulatoryEvents, warnings),
      countSnapshotFile(SNAPSHOT_FILES.marketSentiment, warnings),
      countSnapshotFile(SNAPSHOT_FILES.dailyFactors, warnings),
    ]);
  return {
    announcements,
    regulatoryEvents,
    marketSentiment,
    dailyFactors,
    total: announcements + regulatoryEvents + marketSentiment + dailyFactors,
  };
}

const INSERT_CHUNK_SIZE = 2000;

async function insertInChunks<T>(
  rows: T[],
  insertChunk: (chunk: T[]) => Promise<{ count: number }>,
): Promise<number> {
  let inserted = 0;
  for (let offset = 0; offset < rows.length; offset += INSERT_CHUNK_SIZE) {
    const result = await insertChunk(rows.slice(offset, offset + INSERT_CHUNK_SIZE));
    inserted += result.count;
  }
  return inserted;
}

/** Restore every snapshot row that is not already present in MySQL. */
export async function seedSnapshotData(): Promise<SeedStepOutcome> {
  const bundle = await loadSnapshotBundle();
  const total =
    bundle.announcements.length +
    bundle.regulatoryEvents.length +
    bundle.marketSentiment.length +
    bundle.dailyFactors.length;
  if (total === 0) {
    return {
      status: "skipped",
      inserted: 0,
      updated: 0,
      skipped: 0,
      total: 0,
      message: "种子快照为空",
    };
  }

  const announcementsInserted = await insertInChunks(bundle.announcements, (chunk) =>
    prisma.announcement.createMany({ data: chunk, skipDuplicates: true }),
  );
  const regulatoryInserted = await insertInChunks(bundle.regulatoryEvents, (chunk) =>
    prisma.regulatoryEvent.createMany({ data: chunk, skipDuplicates: true }),
  );
  const sentimentInserted = await insertInChunks(bundle.marketSentiment, (chunk) =>
    prisma.marketSentimentDaily.createMany({ data: chunk, skipDuplicates: true }),
  );
  const factorsInserted = await insertInChunks(bundle.dailyFactors, (chunk) =>
    prisma.dailyFactor.createMany({ data: chunk, skipDuplicates: true }),
  );

  const inserted =
    announcementsInserted + regulatoryInserted + sentimentInserted + factorsInserted;
  return {
    inserted,
    updated: 0,
    skipped: total - inserted,
    total,
    message:
      `公告 ${bundle.announcements.length} · 监管事件 ${bundle.regulatoryEvents.length}` +
      ` · 市场情绪 ${bundle.marketSentiment.length} · 因子值 ${bundle.dailyFactors.length}`,
  };
}
