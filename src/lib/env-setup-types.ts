/**
 * 环境初始化页面的共享类型。
 *
 * 与 `init-seed-types.ts` 同样的约定：不引入任何 server-only 依赖，API 路由与
 * 客户端页面都可以 import。实现见 `src/lib/env-setup.ts`。
 */

export type EnvCheckLevel = "ok" | "warn" | "error";

export interface EnvCheckItem {
  id: string;
  title: string;
  level: EnvCheckLevel;
  detail: string;
  /** 可选的修复提示（直接展示给运维）。 */
  hint?: string;
}

export interface EnvStatus {
  checkedAt: string;
  appRoot: string;
  envFilePath: string;
  venvDir: string;
  venvPython: string;
  requirementsPath: string;
  /** 进程当前生效的 PYTHON_BIN（重启前不会变）。 */
  activePythonBin: string;
  /** `.env` 里配置的 PYTHON_BIN（可能与进程不一致）。 */
  configuredPythonBin: string | null;
  /** 配置与进程不一致 → 需要重启才能生效。 */
  restartRequired: boolean;
  items: EnvCheckItem[];
  /** 没有任何 error 级问题。 */
  ready: boolean;
}

/**
 * 固定动作枚举 —— 不接受用户输入的包名 / URL / 路径。
 *
 * `databaseUrl` 是唯一的例外：它是**一次性写入 `.env` 的连接串**（不是命令参数），
 * 必须在 setup 模式下、持有 token 才能调用；值只写入 `DATABASE_URL` 这一个固定键。
 */
export type EnvAction = "venv" | "pip" | "writePythonBin" | "all" | "databaseUrl";

export interface EnvJobState {
  running: boolean;
  action: EnvAction | null;
  startedAt: string | null;
  finishedAt: string | null;
  exitCode: number | null;
  error: string | null;
  /** 最近若干行输出（环形缓冲）。 */
  logs: string[];
}

/** setup 模式状态（仅首次部署、进程内无 DATABASE_URL 时为 true）。 */
export interface SetupModeInfo {
  /** 是否处于 setup 模式。 */
  enabled: boolean;
  /** `.env` 里是否已写入 DATABASE_URL（写好后需重启才生效）。 */
  databaseUrlWritten: boolean;
  /** 当前请求是否已通过 token 校验。 */
  authorized: boolean;
}

export interface EnvStatusResponse {
  status: EnvStatus;
  job: EnvJobState;
  setup: SetupModeInfo;
}
