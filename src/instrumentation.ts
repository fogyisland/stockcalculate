export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // 首次部署（setup 模式）没有 DATABASE_URL：任务调度与 cron 播种都依赖数据库，
  // 此时直接跳过，等向导写好配置并重启后再启动。
  if (!process.env.DATABASE_URL?.trim()) {
    console.warn(
      "[instrumentation] 未配置 DATABASE_URL（setup 模式），跳过 JobManager 与因子 cron 启动",
    );
    return;
  }
  const { JobManager } = await import("@/lib/job-manager");
  const { ensureFactorCrons } = await import("@/lib/factor-jobs");
  JobManager.getInstance().start();
  // Phase 11: seed the 8 factor-pipeline cron rows. Idempotent — a
  // duplicate registration is harmless (existing pending rows are
  // detected via params.pipelineCmd).
  try {
    const created = await ensureFactorCrons();
    if (created.length > 0) {
      console.log(`[instrumentation] factor crons seeded: ${created.join(", ")}`);
    }
  } catch (err) {
    console.error("[instrumentation] ensureFactorCrons failed:", err);
  }
  console.log("[instrumentation] JobManager.start() registered at boot");
}
