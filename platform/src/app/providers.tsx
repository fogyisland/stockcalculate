"use client";
import "@ant-design/v5-patch-for-react-19";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import { ConfigProvider, App as AntApp } from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ReactNode } from "react";

const FONT_BODY =
  '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';

export function Providers({ children }: { children: ReactNode }) {
  return (
    <AntdRegistry>
      <ConfigProvider
        locale={zhCN}
        theme={{
          token: {
            colorPrimary: "#146b55",
            colorInfo: "#146b55",
            colorSuccess: "#16805b",
            colorError: "#c7382c",
            colorWarning: "#c79a4b",
            colorText: "#0c1f1a",
            colorBgLayout: "#f3f5f1",
            colorBorderSecondary: "#e1e7e0",
            borderRadius: 8,
            fontFamily: FONT_BODY
          },
          components: {
            Layout: {
              headerBg: "#ffffff",
              siderBg: "#ffffff",
              bodyBg: "#f3f5f1"
            },
            Menu: {
              itemSelectedBg: "#e4f0eb",
              itemSelectedColor: "#0f4638",
              itemBorderRadius: 8,
              subMenuItemBg: "transparent"
            }
          }
        }}
      >
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </AntdRegistry>
  );
}
