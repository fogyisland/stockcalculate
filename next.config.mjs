/** @type {import('next').NextConfig} */

// ---- 构建期资源限制（只影响 `next build` 的并发，不改变产物）----
// 服务器 CPU / 内存吃紧时用环境变量收敛并发，默认行为与原来完全一致：
//   NEXT_BUILD_CPUS=2          限制构建并发 worker 数（默认 = CPU 核数）
//   NEXT_BUILD_WORKER_THREADS=0 关闭 worker 线程，改用子进程（更省内存）
//   NEXT_BUILD_SKIP_CHECKS=1   跳过构建内置的 ESLint 与类型检查
// 质量门禁（lint + tsc + test）已在本地打包前由 scripts/package_up.py 强制跑完，
// 服务器只负责构建与运行，因此可以放心跳过内置检查。
const buildCpus = Number.parseInt(process.env.NEXT_BUILD_CPUS ?? "", 10);
const useBuildWorkerThreads = process.env.NEXT_BUILD_WORKER_THREADS !== "0";
const skipBuildChecks = process.env.NEXT_BUILD_SKIP_CHECKS === "1";

const nextConfig = {
  reactStrictMode: true,
  // Allow an isolated build output dir (e.g. NEXT_DIST_DIR=.next-walk) so a
  // second instance can build/run without touching a live dev server's .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Cloud/server hardening + payload trimming.
  poweredByHeader: false,
  compress: true,
  productionBrowserSourceMaps: false,
  transpilePackages: ["antd", "@ant-design/icons", "rc-util", "rc-pagination", "rc-picker"],
  // DuckDB ships a native .node binary. Webpack must not try to bundle it;
  // telling Next to externalize it makes the server require it at runtime.
  serverExternalPackages: ["@duckdb/node-api"],
  // Externalize Node.js built-ins so instrumentation.ts can dynamically
  // import job-manager.ts (which uses child_process / fs / path) without
  // webpack trying to bundle Node built-ins.
  webpack: (config, { isServer }) => {
    if (isServer) {
      const externals = Array.isArray(config.externals) ? config.externals : [];
      config.externals = [
        ...externals,
        {
          child_process: "commonjs child_process",
          fs: "commonjs fs",
          path: "commonjs path",
        },
      ];
    }
    return config;
  },
  experimental: {
    optimizePackageImports: ["antd", "@ant-design/icons", "echarts", "dayjs"],
    ...(Number.isInteger(buildCpus) && buildCpus > 0 ? { cpus: buildCpus } : {}),
    ...(useBuildWorkerThreads ? {} : { workerThreads: false }),
  },
  eslint: { ignoreDuringBuilds: skipBuildChecks },
  typescript: { ignoreBuildErrors: skipBuildChecks },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};
export default nextConfig;
