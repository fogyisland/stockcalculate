/**
 * 服务器首次部署的环境准备向导（CLI）。
 *
 * 与 Web「环境初始化」页面共用 `src/lib/env-setup.ts` 的同一套实现，区别只在
 * 入口：CLI 不需要登录，因此可以处理 **DATABASE_URL** —— 而页面做不到
 * （页面本身要登录，登录又依赖数据库，这是死结）。
 *
 * 幂等：已存在的 `.env` 键、已创建的 `.venv`、已安装的依赖都会被跳过。
 *
 * 用法（cwd 必须是应用根）：
 *   npm run setup                      全量：.env → venv → pip → migrate → seed
 *   npm run setup -- --skip-migrate    只准备环境，不动数据库
 *   npm run setup -- --check           只做自检并打印，不做任何改动
 *   npm run setup -- --database-url "mysql://user:pass@127.0.0.1:3306/stock_platform"
 */
import { spawn } from "child_process";
import path from "path";
import readline from "readline/promises";
import { stdin, stdout } from "process";
import {
  buildEnvStatus,
  ensureVenv,
  installRequirements,
  writePythonBin,
  venvPythonPath,
} from "../src/lib/env-setup";
import { ENV_FILE_PATH, readEnvFile, upsertEnvVars } from "../src/lib/env-file";

interface Options {
  checkOnly: boolean;
  skipMigrate: boolean;
  databaseUrl: string | null;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { checkOnly: false, skipMigrate: false, databaseUrl: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--check") {
      options.checkOnly = true;
    } else if (arg === "--skip-migrate") {
      options.skipMigrate = true;
    } else if (arg === "--database-url") {
      const value = argv[index + 1];
      if (!value) throw new Error("--database-url 缺少参数值");
      options.databaseUrl = value;
      index += 1;
    } else if (arg.startsWith("--database-url=")) {
      options.databaseUrl = arg.slice("--database-url=".length);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return options;
}

function log(line: string): void {
  console.log(line);
}

/** 从 `mysql://user:pass@host:port/db` 里取出库名，便于给出可执行提示。 */
function databaseNameFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    const name = parsed.pathname.replace(/^\//, "");
    return name || null;
  } catch {
    return null;
  }
}

function runNpx(args: string[]): Promise<void> {
  const isWindows = process.platform === "win32";
  const npxBin = path.join(
    process.cwd(),
    "node_modules",
    ".bin",
    isWindows ? "npx.cmd" : "npx",
  );
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(npxBin, args, {
      cwd: process.cwd(),
      stdio: "inherit",
      shell: isWindows,
    });
    proc.on("error", (err) => reject(new Error(`spawn npx 失败：${err.message}`)));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${args.join(" ")} 退出码 ${code}`));
    });
  });
}

async function ensureDatabaseUrl(options: Options): Promise<void> {
  const envFile = await readEnvFile();
  const existing = envFile.values.DATABASE_URL?.trim();
  if (existing) {
    log(`[env] DATABASE_URL 已配置，跳过`);
    return;
  }

  let databaseUrl = options.databaseUrl?.trim() ?? "";
  if (!databaseUrl) {
    if (!stdin.isTTY) {
      throw new Error(
        `DATABASE_URL 未配置，且当前不是交互终端。\n` +
          `请改用：npm run setup -- --database-url "mysql://<用户>:<密码>@127.0.0.1:3306/<库名>"\n` +
          `或手工写入 ${ENV_FILE_PATH}`,
      );
    }
    const rl = readline.createInterface({ input: stdin, output: stdout });
    try {
      log("");
      log("未检测到 DATABASE_URL（部署包不携带 .env，需要在这里提供一次）。");
      databaseUrl = (await rl.question("请输入 MySQL 连接串：")).trim();
    } finally {
      rl.close();
    }
  }

  if (!/^mysql:\/\//i.test(databaseUrl)) {
    throw new Error(`DATABASE_URL 必须以 mysql:// 开头，当前值：${databaseUrl}`);
  }

  await upsertEnvVars({ DATABASE_URL: databaseUrl });
  const dbName = databaseNameFromUrl(databaseUrl);
  log(`[env] 已写入 DATABASE_URL 到 ${ENV_FILE_PATH}`);
  if (dbName) {
    log(`[env] 请确认库已创建：CREATE DATABASE IF NOT EXISTS \`${dbName}\` ...;`);
  }
  log("[env] 提示：本次进程不会自动加载新的 DATABASE_URL（Node 已启动），");
  log("       migrate / seed 步骤会由子进程读取 .env，不受影响。");
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.checkOnly) {
    const status = await buildEnvStatus();
    log(`应用根：${status.appRoot}`);
    log("");
    for (const item of status.items) {
      const mark = item.level === "ok" ? "✔" : item.level === "warn" ? "!" : "✘";
      log(`${mark} ${item.title}：${item.detail}`);
      if (item.hint) log(`    建议：${item.hint}`);
    }
    log("");
    log(status.ready ? "环境就绪。" : "存在阻塞项，请先处理上面标记为 ✘ 的条目。");
    process.exitCode = status.ready ? 0 : 1;
    return;
  }

  log("=== 1/5 数据库连接 ===");
  await ensureDatabaseUrl(options);

  log("");
  log("=== 2/5 Python 虚拟环境 ===");
  await ensureVenv(log);
  log(`解释器：${venvPythonPath()}`);

  log("");
  log("=== 3/5 Python 依赖 ===");
  await installRequirements(log);

  log("");
  log("=== 4/5 写入 PYTHON_BIN ===");
  await writePythonBin(log);

  if (options.skipMigrate) {
    log("");
    log("已按 --skip-migrate 跳过数据库迁移与播种。");
  } else {
    log("");
    log("=== 5/5 数据库迁移与播种 ===");
    await runNpx(["prisma", "migrate", "deploy"]);
    await runNpx(["tsx", "prisma/seed-if-empty.ts"]);
  }

  log("");
  log("环境准备完成。启动服务：npm run build && npm run start:prod");
}

main().catch((err) => {
  console.error("");
  console.error("setup 失败：", err instanceof Error ? err.message : err);
  process.exit(1);
});
