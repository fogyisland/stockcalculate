/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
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
    optimizePackageImports: ["antd", "@ant-design/icons"]
  }
};
export default nextConfig;
