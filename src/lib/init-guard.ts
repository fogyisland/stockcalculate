import { ENV_FILE_PATH, readEnvFile } from "./env-file";

/**
 * 站点初始化状态机。
 *
 * - `unconfigured`：数据库不可用 —— 没有 `DATABASE_URL`，**或** 连接串写了但数据库
 *   连不上（库不存在 / 账号密码错 / MySQL 没起）；此时 `/` 一律跳 `/init`；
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
 * `server.ts` 在监听端口之前一定会先跑 `probeInitStage()`，所以这里只是兜底：
 * 尚未探测时按「有连接串 = ready」处理，避免在探测完成前把站点误判成未初始化。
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
 * 顺序：没有连接串 → `unconfigured`；`.env` 里有 `INIT_COMPLETED=1` → `ready`；
 * 否则查数据库 —— 有账号 `ready`、没账号 `configuring`、**连不上 `unconfigured`**。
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
    // 数据库连不上（库不存在 / 账号密码错 / MySQL 没起）：按「未初始化」处理，
    // 让 `/` 自动跳 `/init` —— 首次部署最常见的卡点就是「.env 写了但库不通」，
    // 这时只有向导能修（重写连接串、建库、迁移）。
    //
    // ⚠️ 代价：线上站点若在数据库不可达时重启，也会被熔断到向导页面，而向导在
    // 初始化完成前不限制访问来源（可写 .env、装依赖、创建管理员）。
    // 已完成初始化的站点会在 `.env` 里留下 `INIT_COMPLETED=1`（上面已优先判定），
    // 因此只有「从未走过向导」的部署才会落到这里。
    console.warn(
      "[init] 数据库探测失败，按「未初始化」处理（/ 将跳转到 /init）：",
      err instanceof Error ? err.message : err,
    );
    return setStage("unconfigured");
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
