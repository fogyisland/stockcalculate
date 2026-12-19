/**
 * 初始化向导第 1 步：数据库连接与建表。
 *
 * 顺序很重要：**先连通性测试，再写 `.env`** —— 写错连接串不该污染配置文件。
 * 连通后写 `.env`、应用到当前进程、换新 Prisma 客户端，最后跑
 * `prisma migrate deploy` 建表（子进程读取我们传入的 DATABASE_URL）。
 */
import { spawn } from "child_process";
import { existsSync } from "fs";
import path from "path";
import { PrismaClient } from "@prisma/client";
import { APP_ROOT } from "./app-paths";
import { ENV_FILE_PATH, upsertEnvVars } from "./env-file";
import { applyDatabaseUrlToProcess } from "./runtime-env";
import { resetPrismaClient } from "./prisma";

const DATABASE_URL_PATTERN = /^mysql:\/\/[^/\s]+(:\d+)?\/\S*$/i;

export function assertValidDatabaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("数据库连接串不能为空");
  if (!DATABASE_URL_PATTERN.test(trimmed)) {
    throw new Error(
      "连接串格式不正确，期望形如 mysql://<用户>:<密码>@127.0.0.1:3306/stock_platform",
    );
  }
  return trimmed;
}

/** 把 Prisma 的连接错误翻译成「下一步该做什么」。 */
function describeConnectionError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/P1000|Authentication failed/i.test(message)) {
    return "用户名或密码错误（P1000）。请确认 MySQL 账号密码，注意密码里的 @ : / 需要 URL 编码。";
  }
  if (/P1001|Can't reach database server/i.test(message)) {
    return "连不上数据库服务器（P1001）。请确认 MySQL 已启动、端口可达（云端注意安全组放行 3306）。";
  }
  if (/P1003|does not exist/i.test(message)) {
    return "数据库不存在（P1003）。请先创建库：CREATE DATABASE stock_platform DEFAULT CHARSET utf8mb4;";
  }
  if (/P1010|Access denied/i.test(message)) {
    return "账号被拒绝访问（P1010）。请确认该账号有该库的权限（GRANT ALL ON stock_platform.*）。";
  }
  return `连接失败：${message}`;
}

/** 用独立客户端测试连通性（不改动当前进程配置）。 */
export async function testDatabaseConnection(databaseUrl: string): Promise<void> {
  const client = new PrismaClient({ datasourceUrl: databaseUrl, log: [] });
  try {
    await client.$queryRaw`SELECT 1`;
  } catch (err) {
    throw new Error(describeConnectionError(err));
  } finally {
    await client.$disconnect().catch(() => undefined);
  }
}

/** Prisma CLI 的 JS 入口（用 `process.execPath` 直接跑，避免 Windows `.cmd` + shell）。 */
function prismaCliEntry(): string {
  const entry = path.join(APP_ROOT, "node_modules", "prisma", "build", "index.js");
  if (!existsSync(entry)) {
    throw new Error(`找不到 Prisma CLI（${entry}），请先执行 npm ci`);
  }
  return entry;
}

/** 执行 `prisma migrate deploy`（幂等：已应用的迁移会被跳过）。 */
export function runMigrations(
  databaseUrl: string,
  onLog: (line: string) => void = () => undefined,
): Promise<void> {
  return new Promise((resolve, reject) => {
    // 用当前 Node 可执行文件直接跑 Prisma CLI 的 JS 入口：跨平台、不需要 shell，
    // 也就没有「参数经 shell 拼接」的注入面。
    const child = spawn(process.execPath, [prismaCliEntry(), "migrate", "deploy"], {
      cwd: APP_ROOT,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      windowsHide: true,
    });
    let stderr = "";
    child.stdout?.on("data", (chunk: Buffer) => onLog(chunk.toString("utf8")));
    child.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      stderr += text;
      onLog(text);
    });
    child.once("error", (err) =>
      reject(new Error(`无法执行 prisma migrate deploy：${err.message}`)),
    );
    child.once("close", (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `数据库迁移失败（退出码 ${code}）。` +
            (stderr.trim() ? ` 详情：${stderr.trim().slice(0, 400)}` : ""),
        ),
      );
    });
  });
}

/**
 * 第 1 步全流程：校验 → 连通性测试 → 写 `.env` → 应用到进程 → 建表。
 * 失败时 `.env` 保持原样（连通性测试在写入之前）。
 */
export async function setupDatabase(
  rawUrl: string,
  onLog: (line: string) => void = () => undefined,
): Promise<void> {
  const databaseUrl = assertValidDatabaseUrl(rawUrl);
  onLog("[db] 测试连接…");
  await testDatabaseConnection(databaseUrl);
  onLog("[db] 连接成功");

  await upsertEnvVars({ DATABASE_URL: databaseUrl });
  onLog(`[db] 已写入 DATABASE_URL 到 ${ENV_FILE_PATH}`);

  applyDatabaseUrlToProcess(databaseUrl);
  await resetPrismaClient();
  onLog("[db] 当前进程已加载新连接串（无需重启）");

  onLog("[db] 执行 prisma migrate deploy 建表…");
  await runMigrations(databaseUrl, onLog);
  onLog("[db] 数据表已就绪");
}
