/** @type {import('next').NextConfig} */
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
    optimizePackageImports: ["antd", "@ant-design/icons", "echarts", "dayjs"]
  },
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
