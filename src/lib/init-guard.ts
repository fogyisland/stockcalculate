import { ENV_FILE_PATH, readEnvFile } from "./env-file";

/**
 * 首次部署的「未初始化」判定。
 *
 * 进程内没有 `DATABASE_URL` 即视为未初始化：此时数据库不可用、登录必然失败，
 * 因此 `server.ts` 会把全站请求熔断到 `/init` 向导，由向导写 `.env`、建虚拟环境、
 * 装 Python 依赖。
 *
 * **向导不做任何访问控制**（初始化就是初始化，不该让人去翻日志复制口令）。
 * 代价是：配置生效并重启之前，任何能访问该端口的人都能写 `.env`、触发
 * `pip install`。所以请只在受控网络里做首次部署，或先写好 `.env` 再对公网开放端口。
 *
 * 一旦 `DATABASE_URL` 生效并重启：熔断解除，`/init` 与 `/api/init` 被封禁
 * （页面跳登录、API 返回 403），此后的环境维护走 `/admin/env`（需 `report:config`）。
 */

/** 是否未初始化（进程内没有可用的 DATABASE_URL）。 */
export function isUninitialized(): boolean {
  return !process.env.DATABASE_URL?.trim();
}

/**
 * `.env` 里是否已写入 DATABASE_URL（用于判断「配置已写好，请重启」）。
 * 进程内尚未加载，但重启后即可生效。
 */
export async function isDatabaseUrlWritten(): Promise<boolean> {
  const snapshot = await readEnvFile();
  return Boolean(snapshot.values.DATABASE_URL?.trim());
}

export { ENV_FILE_PATH };
