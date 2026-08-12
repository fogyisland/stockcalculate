export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { JobManager } = await import(/* webpackIgnore: true */ "@/lib/job-manager");
  JobManager.getInstance().start();
  console.log("[instrumentation] JobManager.start() registered at boot");
}