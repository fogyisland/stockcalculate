/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["antd", "@ant-design/icons", "rc-util", "rc-pagination", "rc-picker"],
  // DuckDB ships a native .node binary. Webpack must not try to bundle it;
  // telling Next to externalize it makes the server require it at runtime.
  serverExternalPackages: ["@duckdb/node-api"],
  experimental: {
    optimizePackageImports: ["antd", "@ant-design/icons"]
  }
};
export default nextConfig;
