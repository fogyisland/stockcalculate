/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  transpilePackages: ["antd", "@ant-design/icons", "rc-util", "rc-pagination", "rc-picker"],
  experimental: {
    optimizePackageImports: ["antd", "@ant-design/icons"]
  }
};
export default nextConfig;
