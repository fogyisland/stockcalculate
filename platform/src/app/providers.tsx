"use client";
import "@ant-design/v5-patch-for-react-19";
import { AntdRegistry } from "@ant-design/nextjs-registry";
import { ConfigProvider, App as AntApp } from "antd";
import zhCN from "antd/locale/zh_CN";
import type { ReactNode } from "react";

const FONT_BODY =
  '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", "Segoe UI", system-ui, sans-serif';
const FONT_MONO =
  '"JetBrains Mono", "Cascadia Mono", "SFMono-Regular", Consolas, monospace';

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
            colorTextSecondary: "#2a3c35",
            colorTextTertiary: "#5a6a62",
            colorBgLayout: "#f3f5f1",
            colorBgContainer: "#ffffff",
            colorBorder: "#d5ddd4",
            colorBorderSecondary: "#e1e7e0",
            borderRadius: 8,
            borderRadiusLG: 14,
            fontFamily: FONT_BODY,
            fontFamilyCode: FONT_MONO,
            boxShadowSecondary: "0 12px 32px rgba(10, 42, 34, 0.1)"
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
              itemHoverBg: "#f1f7f4",
              itemBorderRadius: 8,
              subMenuItemBg: "transparent"
            },
            Card: {
              headerBg: "transparent",
              borderRadiusLG: 14,
              paddingLG: 20
            },
            Table: {
              headerBg: "#f1f7f4",
              headerColor: "#2a3c35",
              rowHoverBg: "#f1f7f4",
              borderColor: "#e1e7e0"
            },
            Tabs: {
              inkBarColor: "#146b55",
              itemSelectedColor: "#0f4638",
              itemHoverColor: "#146b55"
            },
            Button: {
              primaryShadow: "0 2px 6px rgba(20, 107, 85, 0.18)"
            },
            Modal: {
              borderRadiusLG: 14
            }
          }
        }}
      >
        <AntApp>{children}</AntApp>
      </ConfigProvider>
    </AntdRegistry>
  );
}
