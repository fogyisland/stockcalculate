/**
 * 运行期环境变量应用与变更通知。
 *
 * 初始化向导写完 `.env` 后**不需要重启进程**：这里把值写进 `process.env`，
 * 再通知订阅者（`server.ts`）重新评估实时行情闸门并拉起守护进程。
 */

type EnvChangedHandler = () => Promise<void> | void;

type GlobalWithHooks = typeof globalThis & {
  __runtimeEnvHandlers?: Set<EnvChangedHandler>;
};

const G = globalThis as GlobalWithHooks;

function handlers(): Set<EnvChangedHandler> {
  if (!G.__runtimeEnvHandlers) G.__runtimeEnvHandlers = new Set();
  return G.__runtimeEnvHandlers;
}

/** 订阅「运行期环境已变更」；返回取消订阅函数。 */
export function onRuntimeEnvChanged(handler: EnvChangedHandler): () => void {
  handlers().add(handler);
  return () => {
    handlers().delete(handler);
  };
}

/** 通知所有订阅者。单个订阅者失败不影响其它订阅者。 */
export async function notifyRuntimeEnvChanged(): Promise<void> {
  for (const handler of [...handlers()]) {
    try {
      await handler();
    } catch (err) {
      console.error("[runtime-env] 订阅者处理失败：", err);
    }
  }
}

/** 把数据库连接串应用到当前进程（Prisma 客户端随后需要 reset）。 */
export function applyDatabaseUrlToProcess(databaseUrl: string): void {
  process.env.DATABASE_URL = databaseUrl;
}

/** 把 Python 解释器应用到当前进程（守护进程下次 spawn 时读取）。 */
export function applyPythonBinToProcess(pythonBin: string): void {
  process.env.PYTHON_BIN = pythonBin;
}
