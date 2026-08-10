import type { ReactNode } from "react";

export const metadata = {
  title: "Stock Platform",
  description: "A 股数据平台"
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}