import { spawn } from "child_process";
import fs from "fs/promises";
import path from "path";
import { APP_ROOT, DATA_DIR, SCRIPTS_DIR } from "./app-paths";
import { ENV_FILE_PATH, isEnvFileWritable, readEnvFile, upsertEnvVars } from "./env-file";
import { applyPythonBinToProcess, notifyRuntimeEnvChanged } from "./runtime-env";
import type {
  EnvAction,
  EnvCheckItem,
  EnvCheckLevel,
  EnvJobState,
  EnvStatus,
} from "./env-setup-types";

export type { EnvAction, EnvCheckItem, EnvCheckLevel, EnvJobState, EnvStatus };

/**
 * 运行环境自检与 Python 环境准备（虚拟环境 + 依赖安装 + 写入 `PYTHON_BIN`）。
 *
 * 安全边界：这里的动作**只接受固定枚举**，不接受任何用户输入的包名、URL 或
 * 路径 —— 触发 `pip install` 等于一次代码执行，因此入口必须限死
 * `report:config` 权限，且 requirements 固定为包内 `scripts/requirements.txt`。
 *
 * 生效时机：写进 `.env` 的 `PYTHON_BIN` 会**同时应用到当前进程**并通知订阅者
 * （`src/lib/runtime-env.ts`），因此不需要重启服务 —— 守护进程下次 spawn 时就会
 * 用新的解释器。
 */

/** 虚拟环境目录（应用根下）。 */
export const VENV_DIR = path.join(APP_ROOT, ".venv");

/** 虚拟环境内的解释器绝对路径。 */
export function venvPythonPath(): string {
  return process.platform === "win32"
    ? path.join(VENV_DIR, "Scripts", "python.exe")
    : path.join(VENV_DIR, "bin", "python");
}

export const REQUIREMENTS_PATH = path.join(SCRIPTS_DIR, "requirements.txt");

/** 自检时探测的关键依赖（缺失会直接导致守护进程/流水线崩溃）。 */
const REQUIRED_MODULES = [
  "akshare",
  "baostock",
  "pandas",
  "numpy",
  "pyarrow",
  "pymysql",
  "websockets",
  "lightgbm",
  "sklearn",
  "requests",
];

/** 写入 `.env` 的 DATABASE_URL 时用的固定键名（不允许调用方传入任意键）。 */
export const DATABASE_URL_KEY = "DATABASE_URL";

const LOG_LIMIT = 400;

const job: EnvJobState = {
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
  while (job.logs.length > LOG_LIMIT) {
    job.logs.shift();
  }
}

export function getEnvJobState(): EnvJobState {
  return { ...job, logs: [...job.logs] };
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCommand(
  command: string,
  args: string[],
  options: { onOutput?: (chunk: string) => void; cwd?: string } = {},
): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? APP_ROOT,
      env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1" },
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stdout += text;
      options.onOutput?.(text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      options.onOutput?.(text);
    });
    child.once("error", (err) => reject(err));
    child.once("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/** 找到可用于创建虚拟环境的基础解释器（优先 python3，其次 python）。 */
export async function resolveBasePython(): Promise<string | null> {
  const candidates = [process.env.PYTHON_BASE_BIN?.trim(), "python3", "python"].filter(
    (value): value is string => Boolean(value),
  );
  for (const candidate of candidates) {
    try {
      const result = await runCommand(candidate, ["-c", "import sys; print(sys.version_info[0])"]);
      if (result.code === 0) return candidate;
    } catch {
      // 解释器不存在，继续尝试下一个候选。
    }
  }
  return null;
}

/** 探测给定解释器里缺失的依赖模块名。 */
export async function findMissingModules(pythonBin: string): Promise<string[] | null> {
  const script = [
    "import importlib.util as u",
    `mods = ${JSON.stringify(REQUIRED_MODULES)}`,
    "print(','.join(m for m in mods if u.find_spec(m) is None))",
  ].join("; ");
  try {
    const result = await runCommand(pythonBin, ["-c", script]);
    if (result.code !== 0) return null;
    const missing = result.stdout.trim();
    return missing ? missing.split(",").filter(Boolean) : [];
  } catch {
    return null;
  }
}

async function countDailyParquet(): Promise<number> {
  try {
    const entries = await fs.readdir(path.join(DATA_DIR, "daily"));
    return entries.filter((name) => name.endsWith(".parquet")).length;
  } catch {
    return 0;
  }
}

/**
 * 环境自检：只读，不产生任何副作用。
 *
 * 自检要 spawn Python 探测依赖（每次约 0.3–1s），而向导页面每 2 秒轮询一次，
 * 直接每次重算会把服务拖慢。这里做 3 秒 TTL 缓存 + 单飞去重：同一时刻只会有
 * 一次真实探测，并发请求共享同一个 Promise。
 */
const STATUS_TTL_MS = 3000;
let statusCache: { at: number; value: EnvStatus } | null = null;
let statusInflight: Promise<EnvStatus> | null = null;

/** 让下一次自检重新探测（任务结束后调用）。 */
export function invalidateEnvStatusCache(): void {
  statusCache = null;
}

export async function buildEnvStatus(): Promise<EnvStatus> {
  if (statusCache && Date.now() - statusCache.at < STATUS_TTL_MS) {
    return statusCache.value;
  }
  if (statusInflight) return statusInflight;
  statusInflight = computeEnvStatus()
    .then((value) => {
      statusCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      statusInflight = null;
    });
  return statusInflight;
}

async function computeEnvStatus(): Promise<EnvStatus> {
  const items: EnvCheckItem[] = [];
  const envFile = await readEnvFile();

  const databaseUrl = process.env.DATABASE_URL?.trim();
  const databaseUrlInFile = envFile.values.DATABASE_URL?.trim();

  // 「配了连接串」不等于「数据库可用」：首次部署最常见的卡点就是库还没建 / 密码错 /
  // 3306 没放行。这里做一次轻量 ping（SELECT 1），把结果如实反映到自检里。
  let databaseError: string | null = null;
  if (databaseUrl) {
    try {
      const { getPrismaClient } = await import("./prisma");
      await getPrismaClient().$queryRaw`SELECT 1`;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      // Prisma 错误首行是 "Invalid `prisma.$queryRaw()` invocation:"，真正原因在后面，
      // 这里跳过这类前缀行，取第一条有信息量的行。
      const meaningful = message
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !/^Invalid `prisma\./.test(line));
      databaseError = meaningful[0] ?? message;
    }
  }

  items.push({
    id: "databaseUrl",
    title: "数据库连接（DATABASE_URL）",
    // CLI（npm run setup --check）不需要登录：只要 .env 里有值就算就绪。
    // Web 页面必须靠「进程内已加载」才能登录，因此那种场景下要给 warn。
    level: databaseUrl ? (databaseError ? "error" : "ok") : databaseUrlInFile ? "warn" : "error",
    detail: databaseError
      ? `已配置但连不上：${databaseError}`
      : databaseUrl
        ? "已配置且可连接（进程内可见）"
        : databaseUrlInFile
          ? ".env 中有值，但当前进程未加载"
          : "未配置 —— 所有数据库接口都会失败",
    hint: databaseError
      ? "在 /init 向导第 1 步重新填写连接串并建表；或确认 MySQL 已启动、库已创建、3306 已放行"
      : databaseUrl
        ? undefined
        : databaseUrlInFile
          ? "重启服务，或在 /init 向导里重新点「连接并建表」把配置热加载到当前进程"
          : `在 ${ENV_FILE_PATH} 中写入 DATABASE_URL="mysql://<用户>:<密码>@127.0.0.1:3306/stock_platform"，或执行 npm run setup`,
  });

  const writable = await isEnvFileWritable();
  items.push({
    id: "envFile",
    title: ".env 文件",
    level: !envFile.exists ? "warn" : writable ? "ok" : "error",
    detail: envFile.exists
      ? writable
        ? `存在且可写（${ENV_FILE_PATH}）`
        : `存在但当前用户无写权限（${ENV_FILE_PATH}）`
      : `不存在（${ENV_FILE_PATH}）`,
    hint: writable
      ? undefined
      : "把应用目录属主统一给运行服务的用户，例如：sudo chown -R $(whoami) /www/stock",
  });

  const basePython = await resolveBasePython();
  items.push({
    id: "basePython",
    title: "系统 Python 解释器",
    level: basePython ? "ok" : "error",
    detail: basePython ? `可用：${basePython}` : "未找到 python3 / python",
    hint: basePython ? undefined : "安装 Python 3.10+（Ubuntu：sudo apt install -y python3 python3-venv）",
  });

  const venvExists = await pathExists(venvPythonPath());
  items.push({
    id: "venv",
    title: "虚拟环境（.venv）",
    level: venvExists ? "ok" : "warn",
    detail: venvExists ? `已创建：${venvPythonPath()}` : `未创建（${VENV_DIR}）`,
    hint: venvExists ? undefined : "点击「创建虚拟环境」，或手动执行 python3 -m venv .venv",
  });

  const requirementsExists = await pathExists(REQUIREMENTS_PATH);
  items.push({
    id: "requirements",
    title: "依赖清单（scripts/requirements.txt）",
    level: requirementsExists ? "ok" : "error",
    detail: requirementsExists ? REQUIREMENTS_PATH : `缺失：${REQUIREMENTS_PATH}`,
    hint: requirementsExists ? undefined : "部署包不完整，请重新上传 scripts/ 目录",
  });

  const activePythonBin = process.env.PYTHON_BIN?.trim() || "python";
  const configuredPythonBin = envFile.values.PYTHON_BIN ?? null;
  const probeBin = venvExists ? venvPythonPath() : basePython;
  if (probeBin) {
    const missing = await findMissingModules(probeBin);
    items.push({
      id: "pythonDeps",
      title: `Python 依赖（${probeBin}）`,
      level: missing === null ? "error" : missing.length === 0 ? "ok" : "error",
      detail:
        missing === null
          ? "解释器无法执行探测脚本"
          : missing.length === 0
            ? "关键依赖齐全"
            : `缺失：${missing.join("、")}`,
      hint:
        missing && missing.length > 0
          ? "点击「安装依赖」（等价于 .venv/bin/python -m pip install -r scripts/requirements.txt）"
          : undefined,
    });
  } else {
    items.push({
      id: "pythonDeps",
      title: "Python 依赖",
      level: "error",
      detail: "没有可用解释器，无法探测",
      hint: "先安装 Python 3.10+ 并创建虚拟环境",
    });
  }

  const restartRequired =
    Boolean(configuredPythonBin) && configuredPythonBin !== activePythonBin;
  items.push({
    id: "pythonBin",
    title: "PYTHON_BIN 配置",
    level: restartRequired ? "warn" : configuredPythonBin ? "ok" : "warn",
    detail: restartRequired
      ? `.env 配置为 ${configuredPythonBin}，但当前进程仍使用 ${activePythonBin}`
      : configuredPythonBin
        ? `已配置：${configuredPythonBin}`
        : `未配置，进程使用默认值 ${activePythonBin}`,
    hint: restartRequired
      ? "点击「写入 PYTHON_BIN」重新应用（会写 .env 并热加载到当前进程，无需重启）"
      : configuredPythonBin
        ? undefined
        : "点击「写入 PYTHON_BIN」把虚拟环境解释器写进 .env",
  });

  const dailyCount = await countDailyParquet();
  items.push({
    id: "dailyData",
    title: "日线数据（data/daily）",
    level: dailyCount > 0 ? "ok" : "warn",
    detail: dailyCount > 0 ? `${dailyCount} 个 parquet` : "未同步（初始化时「股票池」步骤会标为无源）",
    hint: dailyCount > 0 ? undefined : "解压 stock-daily.tar 到 data/ 目录后再执行数据初始化",
  });

  return {
    checkedAt: new Date().toISOString(),
    appRoot: APP_ROOT,
    envFilePath: ENV_FILE_PATH,
    venvDir: VENV_DIR,
    venvPython: venvPythonPath(),
    requirementsPath: REQUIREMENTS_PATH,
    activePythonBin,
    configuredPythonBin,
    restartRequired,
    items,
    ready: items.every((item) => item.level !== "error"),
  };
}

export async function ensureVenv(onLog: (line: string) => void = () => undefined): Promise<void> {
  if (await pathExists(venvPythonPath())) {
    onLog(`[venv] 已存在，跳过创建：${venvPythonPath()}`);
    return;
  }
  const basePython = await resolveBasePython();
  if (!basePython) {
    throw new Error("未找到 python3 / python，无法创建虚拟环境");
  }
  onLog(`[venv] ${basePython} -m venv ${VENV_DIR}`);
  const result = await runCommand(basePython, ["-m", "venv", VENV_DIR], {
    onOutput: onLog,
  });
  if (result.code !== 0) {
    throw new Error(`创建虚拟环境失败（exit ${result.code}）`);
  }
  if (!(await pathExists(venvPythonPath()))) {
    throw new Error(`虚拟环境已创建但找不到解释器：${venvPythonPath()}`);
  }
  onLog("[venv] 创建完成");
}

export async function installRequirements(
  onLog: (line: string) => void = () => undefined,
): Promise<void> {
  const pythonBin = venvPythonPath();
  if (!(await pathExists(pythonBin))) {
    throw new Error("虚拟环境不存在，请先创建虚拟环境");
  }
  if (!(await pathExists(REQUIREMENTS_PATH))) {
    throw new Error(`依赖清单缺失：${REQUIREMENTS_PATH}`);
  }
  onLog(`[pip] ${pythonBin} -m pip install --upgrade pip`);
  const upgrade = await runCommand(pythonBin, ["-m", "pip", "install", "--upgrade", "pip"], {
    onOutput: onLog,
  });
  if (upgrade.code !== 0) {
    onLog(`[pip] 升级 pip 失败（exit ${upgrade.code}），继续安装依赖`);
  }
  onLog(`[pip] ${pythonBin} -m pip install -r ${REQUIREMENTS_PATH}`);
  const install = await runCommand(
    pythonBin,
    ["-m", "pip", "install", "-r", REQUIREMENTS_PATH],
    { onOutput: onLog },
  );
  if (install.code !== 0) {
    throw new Error(`安装依赖失败（exit ${install.code}）`);
  }
  const missing = await findMissingModules(pythonBin);
  if (missing && missing.length > 0) {
    throw new Error(`安装完成但仍缺失依赖：${missing.join("、")}`);
  }
  onLog("[pip] 依赖安装完成并通过导入探测");
}

export async function writePythonBin(
  onLog: (line: string) => void = () => undefined,
): Promise<void> {
  const pythonBin = venvPythonPath();
  if (!(await pathExists(pythonBin))) {
    throw new Error("虚拟环境不存在，请先创建虚拟环境");
  }
  await upsertEnvVars({ PYTHON_BIN: pythonBin });
  onLog(`[env] 已写入 PYTHON_BIN=${pythonBin}`);
  // 同时应用到当前进程并通知订阅者（server.ts 会重新评估实时行情闸门），
  // 因此不需要重启服务。
  applyPythonBinToProcess(pythonBin);
  invalidateEnvStatusCache();
  onLog("[env] 当前进程已加载新解释器（无需重启）");
  await notifyRuntimeEnvChanged();
}

/**
 * 校验并写入 `DATABASE_URL`（**只写文件，不动当前进程**）。
 *
 * 只写 `DATABASE_URL` 这一个固定键，值必须形如 `mysql://user:pass@host:port/db`。
 *
 * 注意：初始化向导（`/init`）走的是 `src/lib/init-database.ts` 的 `setupDatabase()`，
 * 它会先测连通性、再写文件、再热加载到当前进程并建表；这里只保留给「只写 .env」
 * 的旧入口，写完仍需重启或手动应用。
 */
export async function writeDatabaseUrl(
  databaseUrl: string,
  onLog: (line: string) => void = () => undefined,
): Promise<void> {
  const trimmed = databaseUrl.trim();
  if (!trimmed) {
    throw new Error("DATABASE_URL 不能为空");
  }
  if (!/^mysql:\/\/[^/\s]+(:\d+)?\/\S*$/i.test(trimmed)) {
    throw new Error(
      "DATABASE_URL 格式不正确，期望形如 mysql://<用户>:<密码>@127.0.0.1:3306/stock_platform",
    );
  }
  await upsertEnvVars({ [DATABASE_URL_KEY]: trimmed });
  onLog(`[env] 已写入 DATABASE_URL 到 ${ENV_FILE_PATH}`);
  onLog("[env] 该入口不会热加载配置：重启服务后生效");
}

/**
 * 启动一次环境准备任务（后台执行，不阻塞 HTTP 请求）。
 * 同一时刻只允许一个任务（进程内单飞）；返回 false 表示已有任务在跑。
 *
 * 任务状态只存在进程内存里：服务重启后状态清空，但已完成的副作用
 * （.venv、已安装依赖、.env 里的 PYTHON_BIN）都保留在磁盘上。
 */
export function startEnvJob(action: EnvAction, databaseUrl?: string): boolean {
  if (job.running) return false;
  if (action === "databaseUrl" && !databaseUrl) {
    job.error = "写入 DATABASE_URL 时必须提供连接串";
    job.exitCode = 1;
    return false;
  }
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
      if (action === "databaseUrl") {
        // 只在未初始化时才会走到这里（见 /api/init）。
        await writeDatabaseUrl(databaseUrl as string, pushLog);
      }
      if (action === "venv" || action === "all") {
        await ensureVenv(pushLog);
      }
      if (action === "pip" || action === "all") {
        await installRequirements(pushLog);
      }
      if (action === "writePythonBin" || action === "all") {
        await writePythonBin(pushLog);
      }
      job.exitCode = 0;
      pushLog("[job] 完成");
    } catch (err) {
      job.exitCode = 1;
      job.error = err instanceof Error ? err.message : String(err);
      pushLog(`[job] 失败：${job.error}`);
    } finally {
      job.running = false;
      job.finishedAt = new Date().toISOString();
      // 任务改了磁盘状态（.env / .venv / 依赖），让下一次自检重新探测。
      invalidateEnvStatusCache();
    }
  })();

  return true;
}
