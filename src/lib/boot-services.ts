/**
 * 后台服务启动（JobManager + 因子 cron 播种）。
 *
 * 抽成幂等函数的原因：以前只在 `instrumentation.ts` 启动时跑一次，未初始化时跳过；
 * 现在初始化向导可以在**不重启进程**的前提下走完最后一步，那时必须能把这些
 * 后台服务补起来。
 */

type GlobalWithBoot = typeof globalThis & {
  __backgroundServices?: Promise<void> | null;
};

const G = globalThis as GlobalWithBoot;

async function boot(): Promise<void> {
  const { JobManager } = await import("./job-manager");
  const { ensureFactorCrons } = await import("./factor-jobs");
  try {
    // start() 是异步的（会做 stale 任务回收），必须 await —— 否则失败会变成
    // unhandled rejection，在启动日志里刷一长串 Prisma 堆栈。
    await JobManager.getInstance().start();
    console.log("[boot-services] JobManager started");
  } catch (err) {
    console.error("[boot-services] JobManager 启动失败：", err);
  }
  try {
    const created = await ensureFactorCrons();
    if (created.length > 0) {
      console.log(`[boot-services] factor crons seeded: ${created.join(", ")}`);
    }
  } catch (err) {
    console.error("[boot-services] ensureFactorCrons failed:", err);
  }
}

/** 幂等：并发调用共享同一个 Promise，失败后允许重试。 */
export function startBackgroundServices(): Promise<void> {
  if (!G.__backgroundServices) {
    G.__backgroundServices = boot().catch((err: unknown) => {
      G.__backgroundServices = null;
      console.error("[boot-services] 启动失败：", err);
    });
  }
  return G.__backgroundServices;
}
