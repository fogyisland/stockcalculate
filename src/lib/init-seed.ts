/**
 * Admin database initialization orchestration.
 *
 * `buildInitStatus()` powers GET /api/admin/init (DB table row counts, seed
 * source inventory, step metadata, live progress and last run summary).
 * `runInitSeed()` powers POST /api/admin/init and executes every seed step
 * sequentially behind an in-process lock.
 */
import { ConflictError } from "@/lib/api-error";
import { prisma } from "@/lib/prisma";
import { FACTOR_JOB_SPECS } from "@/lib/factor-jobs";
import {
  DEFAULT_USERS,
  FACTOR_DEFINITIONS,
  PERMISSIONS,
  ROLES,
} from "@/lib/init-seed-catalog";
import { scanSnapshotCounts } from "@/lib/init-seed-snapshots";
import {
  describeError,
  listDailyParquetFiles,
  loadBacktestSources,
  loadModelMetrics,
  loadStockNameMap,
} from "@/lib/init-seed-sources";
import {
  seedBacktestRuns,
  seedCronJobs,
  seedFactorCatalog,
  seedModelArtifacts,
  seedRbac,
  seedSnapshots,
  seedStockUniverse,
} from "@/lib/init-seed-steps";
import type {
  DbTableStatus,
  InitProgress,
  InitStatusResponse,
  SeedRunSummary,
  SeedSourcesSummary,
  SeedStepId,
  SeedStepMeta,
  SeedStepOutcome,
  SeedStepResult,
} from "@/lib/init-seed-types";

const STEP_ORDER: SeedStepId[] = [
  "rbac",
  "factorCatalog",
  "modelArtifacts",
  "stockUniverse",
  "backtestRuns",
  "crons",
  "snapshots",
];

const STEP_TITLES: Record<SeedStepId, string> = {
  rbac: "账号与权限（RBAC）",
  factorCatalog: "因子目录",
  modelArtifacts: "模型产物",
  stockUniverse: "股票池（Top 1000）",
  backtestRuns: "回测结果",
  crons: "因子定时任务",
  snapshots: "采集数据快照",
};

const STEP_DESCRIPTIONS: Record<SeedStepId, string> = {
  rbac: "写入 10 项权限、3 个角色及角色权限，并在缺失时创建 admin / viewer 默认账号（不修改已有账号密码）",
  factorCatalog: "写入 39 个因子定义，保留已存在的 enabled 开关与创建时间",
  modelArtifacts: "解析 data/factor_models 下的模型指标文件，登记模型版本并将最新版本设为 active",
  stockUniverse: "使用 DuckDB 按近 20 日平均成交额（close × volume）从日线 parquet 计算 Top 1000，名称为空时回退股票列表",
  backtestRuns: "从 data/factors/backtest 的明细与成交 parquet 重建 5 个策略的回测指标",
  crons: "确保 8 条因子流水线 Cron 任务存在（已存在则跳过）",
  snapshots: "导入 prisma/seed-snapshots 下的采集数据快照（公告 / 监管事件 / 市场情绪 / 因子值），仅补齐缺失行",
};

const STEP_SOURCES: Record<SeedStepId, string> = {
  rbac: "prisma/seed.ts（内嵌定义）",
  factorCatalog: "scripts/factor_pipeline/seed_factor_catalog.py（内嵌定义）",
  modelArtifacts: "data/factor_models/*_metrics.json",
  stockUniverse: "data/daily/*.parquet + data/stock_list.csv",
  backtestRuns: "data/factors/backtest/bt_*/*.parquet",
  crons: "src/lib/factor-jobs.ts",
  snapshots: "prisma/seed-snapshots/*.json.gz",
};

export interface SeedRunOptions {
  /** 是否补建内置默认账号（向导传 false，避免建出口令公开的 admin/admin）。 */
  createDefaultUsers?: boolean;
}

const STEP_RUNNERS: Record<
  SeedStepId,
  (options: SeedRunOptions) => Promise<SeedStepOutcome>
> = {
  rbac: (options) => seedRbac(options),
  factorCatalog: () => seedFactorCatalog(),
  modelArtifacts: () => seedModelArtifacts(),
  stockUniverse: () => seedStockUniverse(),
  backtestRuns: () => seedBacktestRuns(),
  crons: () => seedCronJobs(),
  snapshots: () => seedSnapshots(),
};

/** 播种步骤的静态目录（不扫描磁盘，供初始化向导直接展示）。 */
export function getSeedStepCatalog(): {
  id: SeedStepId;
  title: string;
  description: string;
  source: string;
}[] {
  return STEP_ORDER.map((id) => ({
    id,
    title: STEP_TITLES[id],
    description: STEP_DESCRIPTIONS[id],
    source: STEP_SOURCES[id],
  }));
}

/** 上一次播种的结果（未执行过则为 null）。 */
export function getLastSeedRun(): SeedRunSummary | null {
  return runtimeState().lastRun;
}

interface TableDef {
  name: string;
  label: string;
  seedable: boolean;
  source: string;
  count: () => Promise<number>;
}

const TABLE_DEFS: TableDef[] = [
  {
    name: "user",
    label: "用户",
    seedable: true,
    source: "RBAC 步骤（缺失时创建默认账号）",
    count: () => prisma.user.count(),
  },
  {
    name: "session",
    label: "登录会话",
    seedable: false,
    source: "运行时生成，不初始化",
    count: () => prisma.session.count(),
  },
  {
    name: "role",
    label: "角色",
    seedable: true,
    source: "RBAC 步骤",
    count: () => prisma.role.count(),
  },
  {
    name: "permission",
    label: "权限",
    seedable: true,
    source: "RBAC 步骤",
    count: () => prisma.permission.count(),
  },
  {
    name: "userrole",
    label: "用户角色关联",
    seedable: true,
    source: "RBAC 步骤",
    count: () => prisma.userRole.count(),
  },
  {
    name: "rolepermission",
    label: "角色权限关联",
    seedable: true,
    source: "RBAC 步骤",
    count: () => prisma.rolePermission.count(),
  },
  {
    name: "userwatchlist",
    label: "自选股",
    seedable: false,
    source: "用户手动维护，无种子源",
    count: () => prisma.userWatchlist.count(),
  },
  {
    name: "collectionjob",
    label: "采集任务",
    seedable: true,
    source: "因子定时任务步骤（8 条 Cron，已存在跳过）",
    count: () => prisma.collectionJob.count(),
  },
  {
    name: "collectionlog",
    label: "任务日志",
    seedable: false,
    source: "运行时生成，不初始化",
    count: () => prisma.collectionLog.count(),
  },
  {
    name: "prediction",
    label: "每日预测",
    seedable: false,
    source: "暂无可 Seed 源（data/ 下无预测产物）",
    count: () => prisma.prediction.count(),
  },
  {
    name: "modelartifact",
    label: "模型产物",
    seedable: true,
    source: "data/factor_models/*_metrics.json",
    count: () => prisma.modelArtifact.count(),
  },
  {
    name: "backtestrun",
    label: "回测结果",
    seedable: true,
    source: "data/factors/backtest/bt_*/*.parquet",
    count: () => prisma.backtestRun.count(),
  },
  {
    name: "factorcatalog",
    label: "因子目录",
    seedable: true,
    source: "内嵌 39 个因子定义",
    count: () => prisma.factorCatalog.count(),
  },
  {
    name: "stockuniverse",
    label: "股票池",
    seedable: true,
    source: "DuckDB 由 data/daily 计算 Top 1000",
    count: () => prisma.stockUniverse.count(),
  },
  {
    name: "gubapost",
    label: "股吧帖子",
    seedable: false,
    source: "暂无可 Seed 源（当前库与快照均无数据）",
    count: () => prisma.gubaPost.count(),
  },
  {
    name: "regulatoryevent",
    label: "监管事件",
    seedable: true,
    source: "种子快照 regulatory-events.json.gz",
    count: () => prisma.regulatoryEvent.count(),
  },
  {
    name: "announcement",
    label: "公告",
    seedable: true,
    source: "种子快照 announcements.json.gz",
    count: () => prisma.announcement.count(),
  },
  {
    name: "marketsentimentdaily",
    label: "市场情绪",
    seedable: true,
    source: "种子快照 market-sentiment-daily.json.gz",
    count: () => prisma.marketSentimentDaily.count(),
  },
  {
    name: "dailyfactor",
    label: "每日因子值",
    seedable: true,
    source: "种子快照 daily-factors.json.gz",
    count: () => prisma.dailyFactor.count(),
  },
  {
    name: "factoranalysisrun",
    label: "因子分析运行",
    seedable: false,
    source: "运行时生成，暂无可 Seed 源",
    count: () => prisma.factorAnalysisRun.count(),
  },
];

interface InitRuntimeState {
  running: boolean;
  startedAt: string | null;
  currentStepId: SeedStepId | null;
  completedSteps: SeedStepResult[];
  lastRun: SeedRunSummary | null;
}

type GlobalWithInitState = typeof globalThis & {
  __initSeedState?: InitRuntimeState;
};

function runtimeState(): InitRuntimeState {
  const globalRef = globalThis as GlobalWithInitState;
  if (!globalRef.__initSeedState) {
    globalRef.__initSeedState = {
      running: false,
      startedAt: null,
      currentStepId: null,
      completedSteps: [],
      lastRun: null,
    };
  }
  return globalRef.__initSeedState;
}

function cloneStepResult(step: SeedStepResult): SeedStepResult {
  return { ...step };
}

function buildStepMetas(sources: SeedSourcesSummary): SeedStepMeta[] {
  const expectedByStep: Record<SeedStepId, number | null> = {
    rbac:
      PERMISSIONS.length +
      ROLES.length +
      ROLES.reduce((sum, role) => sum + role.permissions.length, 0) +
      DEFAULT_USERS.length * 2,
    factorCatalog: FACTOR_DEFINITIONS.length,
    modelArtifacts: sources.modelArtifactFiles.length,
    stockUniverse: 1000,
    backtestRuns: sources.backtestStrategyRows,
    crons: sources.cronDefinitions,
    snapshots: sources.snapshotRows.total,
  };
  const availableByStep: Record<SeedStepId, boolean> = {
    rbac: true,
    factorCatalog: true,
    modelArtifacts: sources.modelArtifactFiles.length > 0,
    stockUniverse: sources.dailyParquetFiles > 0 && sources.stockListCount > 0,
    backtestRuns: sources.backtestStrategyRows > 0,
    crons: true,
    snapshots: sources.snapshotRows.total > 0,
  };
  return STEP_ORDER.map((id) => ({
    id,
    title: STEP_TITLES[id],
    description: STEP_DESCRIPTIONS[id],
    source: STEP_SOURCES[id],
    expected: expectedByStep[id],
    available: availableByStep[id],
  }));
}

async function scanSourceSummary(warnings: string[]): Promise<SeedSourcesSummary> {
  const [modelEntries, dailyFiles, stockNames, backtestDirs, snapshotRows] =
    await Promise.all([
      loadModelMetrics(warnings),
      listDailyParquetFiles(warnings),
      loadStockNameMap(warnings),
      loadBacktestSources(warnings),
      scanSnapshotCounts(warnings),
    ]);
  return {
    factorDefinitions: FACTOR_DEFINITIONS.length,
    modelArtifactFiles: modelEntries.map((entry) => entry.sourceFile),
    dailyParquetFiles: dailyFiles.length,
    stockListCount: stockNames.size,
    backtestRuns: backtestDirs.length,
    backtestStrategyRows: backtestDirs.reduce(
      (sum, dir) => sum + dir.strategies.length,
      0,
    ),
    snapshotRows,
    cronDefinitions: FACTOR_JOB_SPECS.length,
  };
}

export function getInitProgress(): InitProgress {
  const state = runtimeState();
  return {
    running: state.running,
    startedAt: state.startedAt,
    currentStepId: state.currentStepId,
    completedSteps: state.completedSteps.map(cloneStepResult),
  };
}

export async function buildInitStatus(): Promise<InitStatusResponse> {
  const warnings: string[] = [];
  const [sources, tables] = await Promise.all([
    scanSourceSummary(warnings),
    Promise.all(
      TABLE_DEFS.map(async (def): Promise<DbTableStatus> => ({
        name: def.name,
        label: def.label,
        count: await def.count(),
        seedable: def.seedable,
        source: def.source,
      })),
    ),
  ]);

  const nonEmpty = tables.filter((table) => table.count > 0).length;
  const totalRows = tables.reduce((sum, table) => sum + table.count, 0);
  const state = runtimeState();

  return {
    fetchedAt: new Date().toISOString(),
    tables,
    tableSummary: {
      total: tables.length,
      nonEmpty,
      totalRows,
    },
    sources,
    steps: buildStepMetas(sources),
    progress: getInitProgress(),
    lastRun: state.lastRun,
    warnings,
  };
}

export async function runInitSeed(
  options: SeedRunOptions = {},
): Promise<SeedRunSummary> {
  const state = runtimeState();
  if (state.running) {
    throw new ConflictError("already running");
  }

  state.running = true;
  state.startedAt = new Date().toISOString();
  state.currentStepId = null;
  state.completedSteps = [];
  const startedMs = Date.now();

  try {
    const warnings: string[] = [];
    const sources = await scanSourceSummary(warnings);
    const metas = buildStepMetas(sources);
    const metaById = new Map(metas.map((meta) => [meta.id, meta]));
    const results: SeedStepResult[] = [];

    for (const id of STEP_ORDER) {
      const meta = metaById.get(id);
      if (!meta) {
        throw new Error(`缺少步骤定义：${id}`);
      }
      state.currentStepId = id;
      const stepStart = Date.now();
      let result: SeedStepResult;
      try {
        const outcome = await STEP_RUNNERS[id](options);
        result = {
          id,
          title: meta.title,
          status: outcome.status ?? "done",
          inserted: outcome.inserted,
          updated: outcome.updated,
          skipped: outcome.skipped,
          total: outcome.total,
          durationMs: Date.now() - stepStart,
          message: outcome.message,
        };
      } catch (err) {
        const message = describeError(err);
        console.error(`[admin/init] step ${id} failed:`, err);
        result = {
          id,
          title: meta.title,
          status: "error",
          inserted: 0,
          updated: 0,
          skipped: 0,
          total: meta.expected ?? 0,
          durationMs: Date.now() - stepStart,
          message: "",
          error: message,
        };
      }
      state.completedSteps.push(result);
      results.push(result);
    }

    const summary: SeedRunSummary = {
      startedAt: state.startedAt ?? new Date(startedMs).toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedMs,
      steps: results,
    };
    state.lastRun = summary;
    return summary;
  } finally {
    state.running = false;
    state.currentStepId = null;
  }
}
