import { ENV_FILE_PATH, readEnvFile } from "./env-file";

/**
 * 首次部署的 setup 模式判定。
 *
 * 进程内没有 `DATABASE_URL` 即处于 setup 模式：此时数据库不可用、登录必然失败，
 * 因此开放免登录向导 `/setup`，用来写 `.env`、建虚拟环境、装 Python 依赖。
 *
 * **向导不做任何访问控制**（初始化就是初始化，不该让人去翻日志复制口令）。
 * 代价是：配置生效并重启之前，任何能访问该端口的人都能写 `.env`、触发
 * `pip install`。所以请只在受控网络里做首次部署，或先写好 `.env` 再对公网开放端口。
 *
 * 一旦 `DATABASE_URL` 生效并重启，setup 模式自动关闭：`/setup` 跳回登录页，
 * `/api/setup` 返回 403，此后的环境维护走 `/admin/env`（需 `report:config` 权限）。
 */

/** 是否处于 setup 模式（进程内没有可用的 DATABASE_URL）。 */
export function isSetupMode(): boolean {
  return !process.env.DATABASE_URL?.trim();
}

/**
 * setup 模式下 `.env` 是否已带 DATABASE_URL（用于判断「配置已写好，请重启」）。
 * 进程内尚未加载，但重启后即可生效。
 */
export async function isDatabaseUrlWritten(): Promise<boolean> {
  const snapshot = await readEnvFile();
  return Boolean(snapshot.values.DATABASE_URL?.trim());
}

export { ENV_FILE_PATH };
