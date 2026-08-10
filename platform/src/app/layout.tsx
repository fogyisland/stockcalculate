import type { ReactNode } from "react";
import { Providers } from "./providers";

export const metadata = {
  title: "Stock Platform",
  description: "A 股数据平台"
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="zh-CN">
      <body style={{ margin: 0 }}>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
