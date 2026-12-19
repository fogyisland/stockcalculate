/**
 * 初始化向导编排：四步（数据库 → Python 环境 → 管理员 → 数据播种）+ 收尾。
 *
 * 所有耗时动作都在后台单飞执行，前端轮询 `GET /api/init` 看进度；
 * 任何一步失败都只影响该步，已完成的副作用（`.env`、`.venv`、表、管理员）保留。
 */
import { prisma } from "./prisma";
import {
  buildEnvStatus,
  ensureVenv,
  installRequirements,
  writePythonBin,
  type EnvStatus,
} from "./env-setup";
import { upsertEnvVars } from "./env-file";
import { setupDatabase } from "./init-database";
import { createAdminAccount, type AdminInput } from "./init-admin";
import {
  INIT_COMPLETED_KEY,
  getInitStage,
  isDatabaseUrlWritten,
  markConfiguring,
  markReady,
  type InitStage,
} from "./init-guard";
import { getInitProgress, getSeedStepCatalog, runInitSeed, getLastSeedRun } from "./init-seed";
import type { InitProgress, SeedRunSummary } from "./init-seed-types";
import { startBackgroundServices } from "./boot-services";
import { notifyRuntimeEnvChanged } from "./runtime-env";

export type InitAction =
  | "database"
  | "pythonVenv"
  | "pythonPip"
  | "pythonWriteBin"
  | "pythonAll"
  | "admin"
  | "seeds"
  | "finish";

export const INIT_ACTIONS: readonly InitAction[] = [
  "database",
  "pythonVenv",
  "pythonPip",
  "pythonWriteBin",
  "pythonAll",
  "admin",
  "seeds",
  "finish",
];

export interface InitJobPayload {
  databaseUrl?: string;
  admin?: AdminInput;
}

export interface InitJobState {
  running: boolean;
  action: InitAction | null;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  logs: string[];
}

export interface InitStepState {
  done: boolean;
  detail: string;
  hint?: string;
}

export interface InitWizardState {
  stage: InitStage;
  steps: {
    database: InitStepState;
    python: InitStepState;
    admin: InitStepState;
    seeds: InitStepState;
  };
  env: EnvStatus;
  job: InitJobState;
  seedsProgress: InitProgress;
  seedsLastRun: SeedRunSummary | null;
  seedSteps: { id: string; title: string; description: string; source: string }[];
}

const LOG_LIMIT = 400;

const job: InitJobState = {
  running: false,
  action: null,
  startedAt: null,
  finishedAt: null,
  exitCode: null,
  error: null,
  logs: [],
};

function pushLog(line: string): void {
  for (const part of line.split(/\r?\n/)) {
    if (!part.trim()) continue;
    job.logs.push(part);
  }
  while (job.logs.length > LOG_LIMIT) job.logs.shift();
}

export function getInitJobState(): InitJobState {
  return { ...job, logs: [...job.logs] };
}

async function runPythonSteps(action: InitAction): Promise<void> {
  if (action === "pythonVenv" || action === "pythonAll") {
    await ensureVenv(pushLog);
  }
  if (action === "pythonPip" || action === "pythonAll") {
    await installRequirements(pushLog);
  }
  if (action === "pythonWriteBin" || action === "pythonAll") {
    // writePythonBin 内部已写入 .env、应用到当前进程并通知订阅者（无需重启）。
    await writePythonBin(pushLog);
  }
}

async function runFinish(): Promise<void> {
  const adminCount = await prisma.user.count();
  if (adminCount === 0) {
    throw new Error("还没有任何账号，请先完成「管理员账号」步骤");
  }
  await upsertEnvVars({ [INIT_COMPLETED_KEY]: "1" });
  pushLog("[init] 已写入 INIT_COMPLETED=1");
  markReady();
  pushLog("[init] 熔断已解除，/init 已封禁");
  await startBackgroundServices();
  pushLog("[init] 后台任务调度已启动");
  await notifyRuntimeEnvChanged();
}

async function runAction(action: InitAction, payload: InitJobPayload): Promise<void> {
  switch (action) {
    case "database": {
      if (!payload.databaseUrl) throw new Error("缺少数据库连接串");
      await setupDatabase(payload.databaseUrl, pushLog);
      markConfiguring();
      break;
    }
    case "pythonVenv":
    case "pythonPip":
    case "pythonWriteBin":
    case "pythonAll":
      await runPythonSteps(action);
      break;
    case "admin": {
      if (!payload.admin) throw new Error("缺少管理员账号信息");
      await createAdminAccount(payload.admin, pushLog);
      break;
    }
    case "seeds": {
      // 不补建内置默认账号：管理员已在第 3 步创建，避免重新建出口令公开的 admin/admin。
      const summary = await runInitSeed({ createDefaultUsers: false });
      for (const step of summary.steps) {
        const tail = step.error
          ? `失败：${step.error}`
          : `新增 ${step.inserted} / 更新 ${step.updated} / 跳过 ${step.skipped}`;
        pushLog(`[seeds] ${step.title}：${tail}`);
      }
      break;
    }
    case "finish":
      await runFinish();
      break;
  }
}

/** 启动一次向导动作（进程内单飞）；返回 false 表示已有任务在跑。 */
export function startInitJob(action: InitAction, payload: InitJobPayload = {}): boolean {
  if (job.running) return false;
  job.running = true;
  job.action = action;
  job.startedAt = new Date().toISOString();
  job.finishedAt = null;
  job.exitCode = null;
  job.error = null;
  job.logs = [];

  void (async () => {
    try {
      pushLog(`[job] 开始：${action}`);
      await runAction(action, payload);
      job.exitCode = 0;
      pushLog("[job] 完成");
    } catch (err) {
      job.exitCode = 1;
      job.error = err instanceof Error ? err.message : String(err);
      pushLog(`[job] 失败：${job.error}`);
    } finally {
      job.running = false;
      job.finishedAt = new Date().toISOString();
    }
  })();

  return true;
}

async function buildDatabaseStep(): Promise<InitStepState> {
  const written = await isDatabaseUrlWritten();
  if (!process.env.DATABASE_URL?.trim()) {
    return {
      done: false,
      detail: written ? ".env 里已有连接串，但当前进程未加载" : "尚未配置数据库连接",
      hint: "填写 MySQL 连接串后点击「连接并建表」",
    };
  }
  try {
    const tables = await prisma.$queryRaw<{ name: string }[]>`
      SELECT TABLE_NAME AS name FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user'
    `;
    if (tables.length === 0) {
      return { done: false, detail: "已连接，但数据表尚未创建", hint: "重新点击「连接并建表」执行迁移" };
    }
    return { done: true, detail: "已连接，数据表就绪" };
  } catch (err) {
    return {
      done: false,
      detail: `连接失败：${err instanceof Error ? err.message : String(err)}`,
      hint: "检查 MySQL 是否启动、账号密码与库名是否正确",
    };
  }
}

function buildPythonStep(env: EnvStatus): InitStepState {
  const byId = new Map(env.items.map((item) => [item.id, item]));
  const blocking = ["basePython", "venv", "pythonDeps", "pythonBin"]
    .map((id) => byId.get(id))
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const failed = blocking.filter((item) => item.level !== "ok");
  if (failed.length === 0) {
    return { done: true, detail: `虚拟环境与依赖就绪（${env.activePythonBin}）` };
  }
  return {
    done: false,
    detail: failed.map((item) => `${item.title}：${item.detail}`).join("；"),
    hint: failed.map((item) => item.hint).filter(Boolean).join(" ") || "点击「一键准备 Python 环境」",
  };
}

async function buildAdminStep(): Promise<InitStepState> {
  try {
    const admin = await prisma.user.findFirst({
      where: { isActive: true, roles: { some: { role: { code: "admin" } } } },
      select: { username: true },
      orderBy: { id: "asc" },
    });
    if (!admin) {
      return { done: false, detail: "尚未创建管理员账号", hint: "填写用户名与密码后点击「创建管理员」" };
    }
    return { done: true, detail: `管理员账号已就绪：${admin.username}` };
  } catch (err) {
    return {
      done: false,
      detail: `无法查询账号：${err instanceof Error ? err.message : String(err)}`,
      hint: "请先完成第 1 步（数据库连接与建表）",
    };
  }
}

function buildSeedsStep(lastRun: SeedRunSummary | null): InitStepState {
  if (!lastRun) {
    return { done: false, detail: "尚未执行数据播种", hint: "点击「开始播种」，全程可关闭页面" };
  }
  const failed = lastRun.steps.filter((step) => step.status === "error");
  if (failed.length > 0) {
    return {
      done: false,
      detail: `有 ${failed.length} 个播种步骤失败：${failed.map((step) => step.title).join("、")}`,
      hint: "查看下方步骤明细里的错误信息，修复后重新点击「开始播种」（已完成的步骤会自动跳过）",
    };
  }
  return {
    done: true,
    detail: `已完成 ${lastRun.steps.length} 个播种步骤（${Math.round(lastRun.durationMs / 1000)}s）`,
  };
}

/** 汇总向导所需的全部状态（前端每 2 秒轮询一次）。 */
export async function buildInitWizardState(): Promise<InitWizardState> {
  const env = await buildEnvStatus();
  const [database, admin] = await Promise.all([buildDatabaseStep(), buildAdminStep()]);
  const seedsLastRun = getLastSeedRun();
  return {
    stage: getInitStage(),
    steps: {
      database,
      python: buildPythonStep(env),
      admin,
      seeds: buildSeedsStep(seedsLastRun),
    },
    env,
    job: getInitJobState(),
    seedsProgress: getInitProgress(),
    seedsLastRun,
    seedSteps: getSeedStepCatalog().map((step) =>
      step.id === "rbac"
        ? {
            ...step,
            description:
              "写入 10 项权限、3 个角色及角色权限（向导不创建内置默认账号，管理员已在第 3 步创建）",
          }
        : step,
    ),
  };
}
