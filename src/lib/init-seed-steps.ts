/**
 * Idempotent seed steps for the admin database initialization page.
 *
 * Each step mirrors an existing project seed source (Prisma seed, factor
 * catalog seeder, factor pipeline artifacts) and returns a uniform outcome.
 * Existing rows are preserved: user passwords are never reset, and only
 * missing records or changed reference fields are written.
 */
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { ensureFactorCrons, FACTOR_JOB_SPECS } from "@/lib/factor-jobs";
import {
  DEFAULT_USERS,
  FACTOR_DEFINITIONS,
  PERMISSIONS,
  ROLES,
} from "@/lib/init-seed-catalog";
import {
  computeBacktestMetrics,
  parseVersionTimestamp,
  type BacktestTrade,
} from "@/lib/init-seed-calc";
import {
  computeStockUniverse,
  describeError,
  loadBacktestSources,
  loadModelMetrics,
  type BacktestStrategySource,
} from "@/lib/init-seed-sources";
import { seedSnapshotData } from "@/lib/init-seed-snapshots";
import type { SeedStepOutcome } from "@/lib/init-seed-types";

function numbersEqual(left: number | null, right: number | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  const scale = Math.max(1, Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= 1e-9 * scale;
}

function compactDate(raw: unknown, context: string): string {
  const digits = String(raw ?? "").replace(/[^0-9]/g, "");
  const compact = digits.slice(0, 8);
  if (compact.length !== 8) {
    throw new Error(`${context}: 无法解析日期 ${String(raw)}`);
  }
  return compact;
}

// ---------------------------------------------------------------------------
// RBAC + default accounts (mirrors prisma/seed.ts, without password
// resets for existing users)
// ---------------------------------------------------------------------------

export interface SeedRbacOptions {
  /**
   * 是否补建内置默认账号（admin/admin、viewer/viewer）。
   *
   * 初始化向导在第 3 步已经创建了自定义管理员，因此第 4 步播种时必须传 `false`，
   * 否则会把口令公开的默认账号重新建出来。
   */
  createDefaultUsers?: boolean;
}

export async function seedRbac(
  options: SeedRbacOptions = {},
): Promise<SeedStepOutcome> {
  const createDefaultUsers = options.createDefaultUsers ?? true;
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  const [existingPermissions, existingRoles, existingRolePerms, existingUsers, existingUserRoles] =
    await Promise.all([
      prisma.permission.findMany({ select: { code: true, name: true } }),
      prisma.role.findMany({ select: { code: true, name: true } }),
      prisma.rolePermission.findMany({ select: { roleId: true, permissionId: true } }),
      prisma.user.findMany({ select: { id: true, username: true } }),
      prisma.userRole.findMany({ select: { userId: true, roleId: true } }),
    ]);

  const permissionNameByCode = new Map(
    existingPermissions.map((row) => [row.code, row.name]),
  );
  for (const permission of PERMISSIONS) {
    const currentName = permissionNameByCode.get(permission.code);
    if (currentName === undefined) {
      await prisma.permission.create({
        data: { code: permission.code, name: permission.name },
      });
      inserted += 1;
    } else if (currentName !== permission.name) {
      await prisma.permission.update({
        where: { code: permission.code },
        data: { name: permission.name },
      });
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  const roleNameByCode = new Map(existingRoles.map((row) => [row.code, row.name]));
  for (const role of ROLES) {
    const currentName = roleNameByCode.get(role.code);
    if (currentName === undefined) {
      await prisma.role.create({ data: { code: role.code, name: role.name } });
      inserted += 1;
    } else if (currentName !== role.name) {
      await prisma.role.update({
        where: { code: role.code },
        data: { name: role.name },
      });
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  const [permissionRows, roleRows] = await Promise.all([
    prisma.permission.findMany({ select: { id: true, code: true } }),
    prisma.role.findMany({ select: { id: true, code: true } }),
  ]);
  const permissionIdByCode = new Map(
    permissionRows.map((row) => [row.code, row.id]),
  );
  const roleIdByCode = new Map(roleRows.map((row) => [row.code, row.id]));
  const rolePermKeys = new Set(
    existingRolePerms.map((row) => `${row.roleId}:${row.permissionId}`),
  );

  for (const role of ROLES) {
    const roleId = roleIdByCode.get(role.code);
    if (roleId === undefined) {
      throw new Error(`角色 ${role.code} 写入后仍不存在`);
    }
    for (const permissionCode of role.permissions) {
      const permissionId = permissionIdByCode.get(permissionCode);
      if (permissionId === undefined) {
        throw new Error(`权限 ${permissionCode} 写入后仍不存在`);
      }
      const key = `${roleId}:${permissionId}`;
      if (rolePermKeys.has(key)) {
        skipped += 1;
        continue;
      }
      await prisma.rolePermission.create({ data: { roleId, permissionId } });
      rolePermKeys.add(key);
      inserted += 1;
    }
  }

  const userIdByUsername = new Map(
    existingUsers.map((row) => [row.username, row.id]),
  );
  const userRoleKeys = new Set(
    existingUserRoles.map((row) => `${row.userId}:${row.roleId}`),
  );
  for (const userDef of createDefaultUsers ? DEFAULT_USERS : []) {
    const roleId = roleIdByCode.get(userDef.roleCode);
    if (roleId === undefined) {
      throw new Error(`默认账号 ${userDef.username} 的角色 ${userDef.roleCode} 不存在`);
    }
    let userId = userIdByUsername.get(userDef.username);
    if (userId === undefined) {
      const passwordHash = await hashPassword(userDef.password);
      const created = await prisma.user.create({
        data: {
          username: userDef.username,
          passwordHash,
          displayName: userDef.displayName,
          isActive: true,
        },
      });
      userId = created.id;
      userIdByUsername.set(userDef.username, userId);
      inserted += 1;
    } else {
      skipped += 1;
    }
    const key = `${userId}:${roleId}`;
    if (!userRoleKeys.has(key)) {
      await prisma.userRole.create({ data: { userId, roleId } });
      userRoleKeys.add(key);
      inserted += 1;
    } else {
      skipped += 1;
    }
  }

  return {
    inserted,
    updated,
    skipped,
    total: inserted + updated + skipped,
    message: createDefaultUsers
      ? `权限 ${PERMISSIONS.length} · 角色 ${ROLES.length} · ` +
        `默认账号 ${DEFAULT_USERS.length}（已存在账号保留原密码）`
      : `权限 ${PERMISSIONS.length} · 角色 ${ROLES.length} · ` +
        "未创建内置默认账号（管理员已在向导第 3 步创建）",
  };
}

// ---------------------------------------------------------------------------
// Factor catalog (mirrors scripts/factor_pipeline/seed_factor_catalog.py)
// ---------------------------------------------------------------------------

export async function seedFactorCatalog(): Promise<SeedStepOutcome> {
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  const existing = await prisma.factorCatalog.findMany({
    select: { factorName: true, dimension: true, formula: true, source: true },
  });
  const existingByName = new Map(existing.map((row) => [row.factorName, row]));
  const createdAt = new Date();

  for (const definition of FACTOR_DEFINITIONS) {
    const current = existingByName.get(definition.factorName);
    if (!current) {
      await prisma.factorCatalog.create({
        data: {
          factorName: definition.factorName,
          dimension: definition.dimension,
          formula: definition.formula,
          source: definition.source,
          enabled: 1,
          createdAt,
        },
      });
      inserted += 1;
    } else if (
      current.dimension !== definition.dimension ||
      current.formula !== definition.formula ||
      current.source !== definition.source
    ) {
      await prisma.factorCatalog.update({
        where: { factorName: definition.factorName },
        data: {
          dimension: definition.dimension,
          formula: definition.formula,
          source: definition.source,
        },
      });
      updated += 1;
    } else {
      skipped += 1;
    }
  }

  return {
    inserted,
    updated,
    skipped,
    total: FACTOR_DEFINITIONS.length,
    message: `因子目录定义 ${FACTOR_DEFINITIONS.length} 条`,
  };
}

// ---------------------------------------------------------------------------
// Model artifacts (data/factor_models/*_metrics.json)
// ---------------------------------------------------------------------------

export async function seedModelArtifacts(): Promise<SeedStepOutcome> {
  const warnings: string[] = [];
  const entries = await loadModelMetrics(warnings);
  if (entries.length === 0) {
    return {
      status: "skipped",
      inserted: 0,
      updated: 0,
      skipped: 0,
      total: 0,
      message: warnings.length > 0 ? warnings.join("；") : "未找到模型指标文件",
    };
  }

  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  const existing = await prisma.modelArtifact.findMany();
  const existingByVersion = new Map(existing.map((row) => [row.version, row]));

  for (const entry of entries) {
    const current = existingByVersion.get(entry.version);
    if (!current) {
      await prisma.modelArtifact.create({
        data: {
          version: entry.version,
          trainStart: entry.trainStart,
          trainEnd: entry.trainEnd,
          trainDate: entry.trainDate,
          accuracy: entry.accuracy,
          macroF1: entry.macroF1,
          featureImportance: entry.featureImportance,
          artifactPath: entry.artifactPath,
          isActive: entry.isActive,
        },
      });
      inserted += 1;
      continue;
    }
    const isChanged =
      current.trainStart !== entry.trainStart ||
      current.trainEnd !== entry.trainEnd ||
      current.trainDate !== entry.trainDate ||
      !numbersEqual(current.accuracy, entry.accuracy) ||
      !numbersEqual(current.macroF1, entry.macroF1) ||
      current.featureImportance !== entry.featureImportance ||
      current.artifactPath !== entry.artifactPath ||
      current.isActive !== entry.isActive;
    if (!isChanged) {
      skipped += 1;
      continue;
    }
    await prisma.modelArtifact.update({
      where: { version: entry.version },
      data: {
        trainStart: entry.trainStart,
        trainEnd: entry.trainEnd,
        trainDate: entry.trainDate,
        accuracy: entry.accuracy,
        macroF1: entry.macroF1,
        featureImportance: entry.featureImportance,
        artifactPath: entry.artifactPath,
        isActive: entry.isActive,
      },
    });
    updated += 1;
  }

  const versions = entries.map((entry) => entry.version).join("、");
  const warningText = warnings.length > 0 ? `；${warnings.join("；")}` : "";
  return {
    inserted,
    updated,
    skipped,
    total: entries.length,
    message: `模型版本 ${versions}${warningText}`,
  };
}

// ---------------------------------------------------------------------------
// Stock universe (Top 1000 via DuckDB, mirrors universe.py)
// ---------------------------------------------------------------------------

const STOCK_UNIVERSE_INSERT_CHUNK = 500;

export async function seedStockUniverse(): Promise<SeedStepOutcome> {
  const warnings: string[] = [];
  const rows = await computeStockUniverse(warnings);
  if (rows.length === 0) {
    return {
      status: "skipped",
      inserted: 0,
      updated: 0,
      skipped: 0,
      total: 0,
      message: warnings.length > 0 ? warnings.join("；") : "未能计算出股票池",
    };
  }

  const weekStart = rows[0].weekStart;
  const existing = await prisma.stockUniverse.findMany({
    where: { weekStart },
    select: { code: true, name: true, avgAmt20d: true, rankInUniverse: true },
  });
  const existingByCode = new Map(existing.map((row) => [row.code, row]));

  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  const toInsert: typeof rows = [];

  for (const row of rows) {
    const current = existingByCode.get(row.code);
    if (!current) {
      toInsert.push(row);
      continue;
    }
    if (
      current.name === row.name &&
      numbersEqual(current.avgAmt20d, row.avgAmt20d) &&
      current.rankInUniverse === row.rankInUniverse
    ) {
      skipped += 1;
      continue;
    }
    await prisma.stockUniverse.update({
      where: { weekStart_code: { weekStart, code: row.code } },
      data: {
        name: row.name,
        avgAmt20d: row.avgAmt20d,
        rankInUniverse: row.rankInUniverse,
      },
    });
    updated += 1;
  }

  for (let offset = 0; offset < toInsert.length; offset += STOCK_UNIVERSE_INSERT_CHUNK) {
    const chunk = toInsert.slice(offset, offset + STOCK_UNIVERSE_INSERT_CHUNK);
    const result = await prisma.stockUniverse.createMany({
      data: chunk,
      skipDuplicates: true,
    });
    inserted += result.count;
  }

  const warningText = warnings.length > 0 ? `；${warnings.join("；")}` : "";
  return {
    inserted,
    updated,
    skipped,
    total: rows.length,
    message: `周起始 ${weekStart} · 股票池 ${rows.length} 只${warningText}`,
  };
}

// ---------------------------------------------------------------------------
// Backtest runs (data/factors/backtest/bt_*)
// ---------------------------------------------------------------------------

async function readDetailParquet(
  conn: DuckDBConnection,
  detailPath: string,
): Promise<{ startDate: string; endDate: string; dailyPnl: number[] }> {
  const escaped = detailPath.replace(/'/g, "''");
  const reader = await conn.runAndReadAll(
    `SELECT CAST(date AS VARCHAR) AS trade_date, daily_pnl
     FROM read_parquet('${escaped}')`,
  );
  const records = reader.getRowObjects() as Array<Record<string, unknown>>;
  const dailyPnl: number[] = [];
  let startDate: string | null = null;
  let endDate: string | null = null;
  for (const record of records) {
    const compact = compactDate(record.trade_date, detailPath);
    if (startDate === null || compact < startDate) startDate = compact;
    if (endDate === null || compact > endDate) endDate = compact;
    const rawPnl = record.daily_pnl;
    if (rawPnl === null || rawPnl === undefined) {
      throw new Error(`${detailPath}: daily_pnl 为空`);
    }
    const pnl = Number(rawPnl);
    if (!Number.isFinite(pnl)) {
      throw new Error(`${detailPath}: daily_pnl 非法（${String(rawPnl)}）`);
    }
    dailyPnl.push(pnl);
  }
  if (startDate === null || endDate === null) {
    throw new Error(`${detailPath}: 回测明细为空`);
  }
  return { startDate, endDate, dailyPnl };
}

async function readTradesParquet(
  conn: DuckDBConnection,
  tradesPath: string,
): Promise<BacktestTrade[]> {
  const escaped = tradesPath.replace(/'/g, "''");
  const reader = await conn.runAndReadAll(
    `SELECT ret, pred_class FROM read_parquet('${escaped}')`,
  );
  const records = reader.getRowObjects() as Array<Record<string, unknown>>;
  const trades: BacktestTrade[] = [];
  for (const record of records) {
    const rawRet = record.ret;
    if (rawRet === null || rawRet === undefined) continue;
    const ret = Number(rawRet);
    if (!Number.isFinite(ret)) continue;
    const rawClass = record.pred_class;
    trades.push({
      ret,
      predClass: typeof rawClass === "string" ? rawClass : null,
    });
  }
  return trades;
}

interface BacktestComparable {
  runId: string;
  startDate: string;
  endDate: string;
  modelVersion: string;
  totalReturn: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  hitRate: number | null;
  winRate: number | null;
  detailPath: string | null;
}

interface BacktestRowData extends BacktestComparable {
  totalReturn: number;
  sharpe: number;
  maxDrawdown: number;
  hitRate: number;
  winRate: number;
  detailPath: string;
}

function backtestRowMatches(
  existing: BacktestComparable,
  next: BacktestRowData,
): boolean {
  return (
    existing.startDate === next.startDate &&
    existing.endDate === next.endDate &&
    existing.modelVersion === next.modelVersion &&
    numbersEqual(existing.totalReturn, next.totalReturn) &&
    numbersEqual(existing.sharpe, next.sharpe) &&
    numbersEqual(existing.maxDrawdown, next.maxDrawdown) &&
    numbersEqual(existing.hitRate, next.hitRate) &&
    numbersEqual(existing.winRate, next.winRate) &&
    existing.detailPath === next.detailPath
  );
}

async function buildBacktestRow(
  conn: DuckDBConnection,
  dirName: string,
  source: BacktestStrategySource,
  modelVersion: string,
): Promise<BacktestRowData> {
  const detail = await readDetailParquet(conn, source.detailPath);
  const trades = await readTradesParquet(conn, source.tradesPath);
  const metrics = computeBacktestMetrics(detail.dailyPnl, trades);
  return {
    runId: `${dirName}_${source.strategy}`,
    startDate: detail.startDate,
    endDate: detail.endDate,
    modelVersion,
    totalReturn: metrics.totalReturn,
    sharpe: metrics.sharpe,
    maxDrawdown: metrics.maxDrawdown,
    hitRate: metrics.hitRate,
    winRate: metrics.winRate,
    detailPath: source.detailPath,
  };
}

export async function seedBacktestRuns(): Promise<SeedStepOutcome> {
  const warnings: string[] = [];
  const dirs = await loadBacktestSources(warnings);
  const totalPairs = dirs.reduce((sum, dir) => sum + dir.strategies.length, 0);
  if (totalPairs === 0) {
    return {
      status: "skipped",
      inserted: 0,
      updated: 0,
      skipped: 0,
      total: 0,
      message: warnings.length > 0 ? warnings.join("；") : "未找到有效回测产物",
    };
  }

  const activeModel = await prisma.modelArtifact.findFirst({
    where: { isActive: 1 },
    orderBy: { trainDate: "desc" },
    select: { version: true },
  });
  if (!activeModel) {
    return {
      status: "skipped",
      inserted: 0,
      updated: 0,
      skipped: totalPairs,
      total: totalPairs,
      message: "缺少 active 模型（ModelArtifact isActive=1），跳过回测结果重建",
    };
  }

  // Historical runs were produced by whichever model was active at that
  // time — stamping them all with the *current* active model would rewrite
  // history (e.g. the August runs were scored with v20260815160203).
  // Resolve the applicable model per directory from the model artefacts on
  // disk, falling back to the active model when nothing precedes the run.
  const modelVersions = (await loadModelMetrics(warnings))
    .map((entry) => ({ version: entry.version, at: parseVersionTimestamp(entry.version) }))
    .filter(
      (entry): entry is { version: string; at: Date } => entry.at !== null,
    )
    .sort((left, right) => left.at.getTime() - right.at.getTime());

  const resolveModelVersion = (runAt: Date): string => {
    let resolved: string | null = null;
    let resolvedAt = Number.NEGATIVE_INFINITY;
    for (const entry of modelVersions) {
      const stamp = entry.at.getTime();
      if (stamp <= runAt.getTime() && stamp > resolvedAt) {
        resolvedAt = stamp;
        resolved = entry.version;
      }
    }
    return resolved ?? activeModel.version;
  };

  const existingRows = await prisma.backtestRun.findMany({
    select: {
      runId: true,
      startDate: true,
      endDate: true,
      modelVersion: true,
      totalReturn: true,
      sharpe: true,
      maxDrawdown: true,
      hitRate: true,
      winRate: true,
      detailPath: true,
    },
  });
  const existingByRunId = new Map<string, BacktestComparable>(
    existingRows.map((row) => [
      row.runId,
      {
        runId: row.runId,
        startDate: row.startDate,
        endDate: row.endDate,
        modelVersion: row.modelVersion,
        totalReturn: row.totalReturn,
        sharpe: row.sharpe,
        maxDrawdown: row.maxDrawdown,
        hitRate: row.hitRate,
        winRate: row.winRate,
        detailPath: row.detailPath,
      },
    ]),
  );

  let inserted = 0;
  let updated = 0;
  let skipped = 0;
  let processed = 0;

  const instance = await DuckDBInstance.create();
  try {
    const conn = await instance.connect();
    try {
      for (const dir of dirs) {
        for (const source of dir.strategies) {
          const next = await buildBacktestRow(
            conn,
            dir.dirName,
            source,
            resolveModelVersion(dir.createdAt),
          );
          processed += 1;
          const current = existingByRunId.get(next.runId);
          if (!current) {
            await prisma.backtestRun.create({
              data: {
                runId: next.runId,
                startDate: next.startDate,
                endDate: next.endDate,
                modelVersion: next.modelVersion,
                totalReturn: next.totalReturn,
                sharpe: next.sharpe,
                maxDrawdown: next.maxDrawdown,
                hitRate: next.hitRate,
                winRate: next.winRate,
                detailPath: next.detailPath,
                userId: null,
                createdAt: dir.createdAt,
              },
            });
            existingByRunId.set(next.runId, next);
            inserted += 1;
            continue;
          }
          if (backtestRowMatches(current, next)) {
            skipped += 1;
            continue;
          }
          await prisma.backtestRun.update({
            where: { runId: next.runId },
            data: {
              startDate: next.startDate,
              endDate: next.endDate,
              modelVersion: next.modelVersion,
              totalReturn: next.totalReturn,
              sharpe: next.sharpe,
              maxDrawdown: next.maxDrawdown,
              hitRate: next.hitRate,
              winRate: next.winRate,
              detailPath: next.detailPath,
            },
          });
          existingByRunId.set(next.runId, next);
          updated += 1;
        }
      }
    } finally {
      conn.closeSync();
    }
  } catch (err) {
    throw new Error(
      `回测结果重建失败（已处理 ${processed}/${totalPairs} 条）：${describeError(err)}`,
    );
  } finally {
    instance.closeSync();
  }

  const warningText = warnings.length > 0 ? `；${warnings.join("；")}` : "";
  return {
    inserted,
    updated,
    skipped,
    total: totalPairs,
    message:
      `${dirs.length} 个回测目录 · ${processed} 条策略结果 · ` +
      `按运行时点匹配模型版本${warningText}`,
  };
}

// ---------------------------------------------------------------------------
// Factor pipeline crons + MySQL snapshots
// ---------------------------------------------------------------------------

export async function seedCronJobs(): Promise<SeedStepOutcome> {
  const created = await ensureFactorCrons();
  const total = FACTOR_JOB_SPECS.length;
  const inserted = created.length;
  const skipped = Math.max(0, total - inserted);
  return {
    inserted,
    updated: 0,
    skipped,
    total,
    message:
      inserted > 0
        ? `新建 ${inserted} 条因子流水线定时任务，其余 ${skipped} 条已存在`
        : `${total} 条因子流水线定时任务均已存在`,
  };
}

export async function seedSnapshots(): Promise<SeedStepOutcome> {
  return seedSnapshotData();
}
