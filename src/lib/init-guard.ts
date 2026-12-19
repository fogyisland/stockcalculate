import { ENV_FILE_PATH, readEnvFile } from "./env-file";

/**
 * 站点初始化状态机。
 *
 * - `unconfigured`：进程内没有 `DATABASE_URL` —— 数据库不可用，登录必然失败；
 * - `configuring`：连接串已生效、表已建好，但初始化流程还没走完（管理员 / 播种）；
 * - `ready`：初始化完成 —— 全站熔断解除，`/init` 与 `/api/init` 封禁。
 *
 * 判定放在 Node 侧（`server.ts` 的 HTTP 入口 + 本模块），不用中间件：中间件跑在
 * edge runtime，读运行期环境变量不可靠，而这里与 API 路由共用同一个 `process.env`。
 *
 * **向导不做任何访问控制**（初始化就是初始化，不该让人去翻日志复制口令）。
 * 代价是：初始化完成之前，任何能访问该端口的人都能写 `.env`、触发 `pip install`。
 * 所以请只在受控网络里做首次部署，或先写好 `.env` 再对公网开放端口。
 */

/** `.env` 里标记「初始化已完成」的键（写入后重启也保持 ready）。 */
export const INIT_COMPLETED_KEY = "INIT_COMPLETED";

export type InitStage = "unconfigured" | "configuring" | "ready";

type GlobalWithStage = typeof globalThis & { __initStage?: InitStage };

const G = globalThis as GlobalWithStage;

function setStage(stage: InitStage): InitStage {
  G.__initStage = stage;
  return stage;
}

/**
 * 当前阶段（同步读取，供 HTTP 入口逐请求判定）。
 *
 * 尚未探测时按最保守推断：有连接串视为 ready（保持既有线上行为，避免数据库
 * 短暂抖动就把线上服务熔断到向导），没有则视为未初始化。
 */
export function getInitStage(): InitStage {
  if (G.__initStage) return G.__initStage;
  return process.env.DATABASE_URL?.trim() ? "ready" : "unconfigured";
}

/** 是否还需要走初始化向导（未完成）。 */
export function isUninitialized(): boolean {
  return getInitStage() !== "ready";
}

/**
 * 探测并写入阶段（启动时调用一次；向导每完成一步也会刷新）。
 *
 * 数据库探测失败时**按 ready 处理**：线上服务可能只是数据库短暂不可达，
 * 不能因此把整个站点熔断到初始化向导。
 */
export async function probeInitStage(): Promise<InitStage> {
  if (!process.env.DATABASE_URL?.trim()) {
    return setStage("unconfigured");
  }

  try {
    const snapshot = await readEnvFile();
    if (snapshot.values[INIT_COMPLETED_KEY]?.trim() === "1") {
      return setStage("ready");
    }
  } catch (err) {
    console.warn("[init] 读取 .env 失败，继续用数据库探测：", err);
  }

  try {
    const { getPrismaClient } = await import("./prisma");
    const client = getPrismaClient();
    await client.$queryRaw`SELECT 1`;
    const userCount = await client.user.count();
    return setStage(userCount > 0 ? "ready" : "configuring");
  } catch (err) {
    console.warn(
      "[init] 数据库探测失败，按「已初始化」处理（不熔断线上服务）：",
      err instanceof Error ? err.message : err,
    );
    return setStage("ready");
  }
}

/** 向导显式设置阶段（database 步骤成功后进入 configuring）。 */
export function markConfiguring(): InitStage {
  return setStage("configuring");
}

/** 向导最后一步调用：标记完成（持久化标记由调用方写入 `.env`）。 */
export function markReady(): InitStage {
  return setStage("ready");
}

/** `.env` 里是否已写入 DATABASE_URL（用于「配置已写好」的展示）。 */
export async function isDatabaseUrlWritten(): Promise<boolean> {
  const snapshot = await readEnvFile();
  return Boolean(snapshot.values.DATABASE_URL?.trim());
}

export { ENV_FILE_PATH };
