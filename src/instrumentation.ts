export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // 首次部署（站点未初始化）没有 DATABASE_URL：任务调度与 cron 播种都依赖数据库，
  // 此时直接跳过；等向导在页面里完成初始化后，由 `startBackgroundServices()`
  // 在进程内补起来（无需重启）。
  if (!process.env.DATABASE_URL?.trim()) {
    console.warn(
      "[instrumentation] 未配置 DATABASE_URL（站点未初始化），跳过 JobManager 与因子 cron 启动",
    );
    return;
  }
  const { startBackgroundServices } = await import("@/lib/boot-services");
  await startBackgroundServices();
}
