export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // 先探测数据库是否可用：JobManager 与因子 cron 全部依赖数据库，库不可用时硬启动
  // 只会刷一长串 Prisma 连接错误。等向导在页面里完成初始化后，由
  // `startBackgroundServices()` 在进程内补起来（无需重启）。
  //
  // 注意：这里**不能** import `@/lib/init-guard` —— 它会带进 `env-file.ts`（`fs/promises`），
  // 而 instrumentation 会被 edge 编译器一起打包，解析不到 Node 内置模块会直接构建失败。
  // 因此只做一次最小连通性探测，判定规则与 init-guard 保持一致（连不上 = 未初始化）。
  if (!process.env.DATABASE_URL?.trim()) {
    console.warn(
      "[instrumentation] 未配置 DATABASE_URL（站点未初始化），跳过 JobManager 与因子 cron 启动",
    );
    return;
  }

  try {
    const { getPrismaClient } = await import("@/lib/prisma");
    await getPrismaClient().$queryRaw`SELECT 1`;
  } catch (err) {
    console.warn(
      "[instrumentation] 数据库不可用（站点未初始化），跳过 JobManager 与因子 cron 启动：",
      err instanceof Error ? err.message.split("\n")[0] : err,
    );
    return;
  }

  const { startBackgroundServices } = await import("@/lib/boot-services");
  await startBackgroundServices();
}
