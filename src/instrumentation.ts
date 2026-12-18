export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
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
