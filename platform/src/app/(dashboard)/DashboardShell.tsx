"use client";
import { Layout, Menu } from "antd";
import {
  DatabaseOutlined,
  FilterOutlined,
  LineChartOutlined,
  FundProjectionScreenOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  CloudDownloadOutlined,
  TeamOutlined,
  ScheduleOutlined
} from "@ant-design/icons";
import Link from "next/link";
import type { MenuProps } from "antd";
import { UserMenu } from "@/components/UserMenu";

const MENU_ITEMS = [
  { key: "/dashboard", icon: <LineChartOutlined />, label: <Link href="/dashboard">概览</Link> },
  { key: "/data", icon: <DatabaseOutlined />, label: <Link href="/data">数据浏览</Link>, perm: "data:read" },
  { key: "/screener", icon: <FilterOutlined />, label: <Link href="/screener">选股器</Link>, perm: "screener:run" },
  { key: "/backtest", icon: <FundProjectionScreenOutlined />, label: <Link href="/backtest">回测</Link>, perm: "backtest:run" },
  { key: "/factors", icon: <LineChartOutlined />, label: <Link href="/factors">因子分析</Link>, perm: "factor:run" },
  { key: "/realtime", icon: <ThunderboltOutlined />, label: <Link href="/realtime">实时行情</Link>, perm: "realtime:read" },
  { key: "/jobs", icon: <CloudDownloadOutlined />, label: <Link href="/jobs">采集管理</Link>, perm: "job:run" },
  { key: "/users", icon: <TeamOutlined />, label: <Link href="/users">用户管理</Link>, perm: "admin:user" },
  { key: "/reports", icon: <FileTextOutlined />, label: <Link href="/reports">报告中心</Link>, perm: "report:export" },
  { key: "/admin/reports", icon: <ScheduleOutlined />, label: <Link href="/admin/reports">报告调度</Link>, perm: "report:config" }
];

interface Props {
  username: string;
  displayName: string | null;
  permissions: string[];
  children: React.ReactNode;
}

export function DashboardShell({ username, displayName, permissions, children }: Props) {
  const items: MenuProps["items"] = MENU_ITEMS
    .filter(m => !m.perm || permissions.includes(m.perm))
    .map(({ key, icon, label }) => ({ key, icon, label }));

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Sider theme="dark" breakpoint="lg" collapsedWidth={0}>
        <div
          style={{
            color: "#fff",
            padding: 16,
            textAlign: "center",
            fontWeight: "bold",
            fontSize: 16,
            borderBottom: "1px solid #1f1f1f"
          }}
        >
          A 股数据平台
        </div>
        <Menu theme="dark" mode="inline" items={items} defaultSelectedKeys={["/dashboard"]} />
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            background: "#fff",
            padding: "0 24px",
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            borderBottom: "1px solid #f0f0f0"
          }}
        >
          <div />
          <UserMenu username={username} displayName={displayName} />
        </Layout.Header>
        <Layout.Content style={{ padding: 24, background: "#f0f2f5" }}>{children}</Layout.Content>
      </Layout>
    </Layout>
  );
}
