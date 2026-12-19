import { PrismaClient } from "@prisma/client";

/**
 * 进程内共享的 Prisma 客户端（惰性创建 + 可热重载）。
 *
 * 为什么不是模块级 `new PrismaClient()`：初始化向导要在**不重启进程**的前提下
 * 写入 `DATABASE_URL` 并立刻建表、建管理员。Prisma 在构造时读取 `process.env`，
 * 所以这里按「当前 DATABASE_URL」惰性创建，URL 变化后调用 `resetPrismaClient()`
 * 即可换新连接 —— 页面内闭环，无需 SSH 重启。
 *
 * 对外仍导出 `prisma`，用 Proxy 转发到当前客户端，因此全仓库现有的
 * `import { prisma } from "@/lib/prisma"` 一行都不用改。
 */

type GlobalWithPrisma = typeof globalThis & {
  __prismaClient?: PrismaClient | null;
  __prismaClientUrl?: string | null;
};

const G = globalThis as GlobalWithPrisma;

// Query-level Prisma logging is noisy (every auth check prints SQL), so make
// it opt-in via PRISMA_LOG_QUERY=1 instead of enabling it for all dev runs.
const shouldLogQueries = process.env.PRISMA_LOG_QUERY === "1";

function currentDatabaseUrl(): string {
  return process.env.DATABASE_URL?.trim() ?? "";
}

/** 取当前客户端；URL 变了会自动换新（旧的先断开，避免连接泄漏）。 */
export function getPrismaClient(): PrismaClient {
  const url = currentDatabaseUrl();
  if (!url) {
    throw new Error("数据库未配置（站点未初始化），无法访问 prisma");
  }
  if (G.__prismaClient && G.__prismaClientUrl === url) {
    return G.__prismaClient;
  }

  const previous = G.__prismaClient ?? null;
  const client = new PrismaClient({
    log: shouldLogQueries ? ["query", "error", "warn"] : ["error"],
    datasourceUrl: url,
  });
  G.__prismaClient = client;
  G.__prismaClientUrl = url;

  if (previous) {
    void previous.$disconnect().catch((err: unknown) => {
      console.warn("[prisma] 旧客户端断开失败（忽略）：", err);
    });
  }
  return client;
}

/** 主动丢弃当前客户端（写完 DATABASE_URL / 关闭服务时调用）。 */
export async function resetPrismaClient(): Promise<void> {
  const previous = G.__prismaClient ?? null;
  G.__prismaClient = null;
  G.__prismaClientUrl = null;
  if (!previous) return;
  try {
    await previous.$disconnect();
  } catch (err) {
    console.warn("[prisma] 断开失败（忽略）：", err);
  }
}

/**
 * 当前客户端代理：属性访问转发到 `getPrismaClient()`，方法绑定到真实客户端
 * （`$transaction`、`$queryRaw` 等都依赖正确的 `this`）。
 */
export const prisma: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, property) {
    const client = getPrismaClient();
    const value = Reflect.get(client as unknown as object, property);
    return typeof value === "function" ? value.bind(client) : value;
  },
  has(_target, property) {
    return Reflect.has(getPrismaClient() as unknown as object, property);
  },
});
