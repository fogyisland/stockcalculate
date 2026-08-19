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
  ScheduleOutlined,
  ExperimentOutlined
} from "@ant-design/icons";
import Link from "next/link";
import type { MenuProps } from "antd";
import { UserMenu } from "@/components/UserMenu";

interface MenuItemDef {
  key: string;
  icon?: React.ReactNode;
  label: React.ReactNode;
  perm?: string;
  children?: MenuItemDef[];
}

const MENU_ITEMS: MenuItemDef[] = [
  { key: "/dashboard", icon: <LineChartOutlined />, label: <Link href="/dashboard">概览</Link> },
  { key: "/data", icon: <DatabaseOutlined />, label: <Link href="/data">数据浏览</Link>, perm: "data:read" },
  { key: "/screener", icon: <FilterOutlined />, label: <Link href="/screener">选股器</Link>, perm: "screener:run" },
  { key: "/backtest", icon: <FundProjectionScreenOutlined />, label: <Link href="/backtest">回测</Link>, perm: "backtest:run" },
  { key: "/factors", icon: <LineChartOutlined />, label: <Link href="/factors">因子分析</Link>, perm: "factor:run" },
  { key: "/realtime", icon: <ThunderboltOutlined />, label: <Link href="/realtime">实时行情</Link>, perm: "realtime:read" },
  { key: "/jobs", icon: <CloudDownloadOutlined />, label: <Link href="/jobs">采集管理</Link>, perm: "job:run" },
  { key: "/users", icon: <TeamOutlined />, label: <Link href="/users">用户管理</Link>, perm: "admin:user" },
  { key: "/reports", icon: <FileTextOutlined />, label: <Link href="/reports">报告中心</Link>, perm: "report:export" },
  { key: "/admin/reports", icon: <ScheduleOutlined />, label: <Link href="/admin/reports">报告调度</Link>, perm: "report:config" },
  // Phase 11 T9 — user-facing predictions page (gated by report:export, matches the API).
  { key: "/predictions", icon: <ThunderboltOutlined />, label: <Link href="/predictions">预测</Link>, perm: "report:export" },
  // Phase 11 T9 — admin sub-menu. Children inherit the parent's `report:config` perm.
  // Note: the previous "因子库 → /admin/factors" child was removed in Phase 7 T8
  // because T6's /admin/factors is now the unified factor analysis main page;
  // see Phase 7 cleanup task #198 (delete dead FactorCatalogPage.tsx).
  {
    key: "/admin/predictions",
    icon: <ExperimentOutlined />,
    label: <Link href="/admin/predictions">预测管理</Link>,
    perm: "report:config",
    children: [
      { key: "/admin/predictions", label: <Link href="/admin/predictions">概览</Link> },
      { key: "/admin/predictions/operations", label: <Link href="/admin/predictions/operations">触发操作</Link> },
    ],
  },
  // Phase 7 T8 — factor analysis product menu. Children inherit the parent's `report:config` perm.
  {
    key: "/admin/factors",
    icon: <ExperimentOutlined />,
    label: <Link href="/admin/factors">因子分析</Link>,
    perm: "report:config",
    children: [
      { key: "/admin/factors", label: <Link href="/admin/factors">因子目录</Link> },
      { key: "/admin/factors/correlation", label: <Link href="/admin/factors/correlation">相关性矩阵</Link> },
      { key: "/admin/factors/runs", label: <Link href="/admin/factors/runs">运行历史</Link> },
    ],
  },
];

interface Props {
  username: string;
  displayName: string | null;
  permissions: string[];
  children: React.ReactNode;
}

export function DashboardShell({ username, displayName, permissions, children }: Props) {
  // Filter by perm. Parent must pass; children inherit the parent perm (we
  // don't store per-child perms in the source). The parent's perm check
  // already gates the whole sub-tree, so a user with report:config sees
  // all 3 children; a user without it sees none.
  const items: MenuProps["items"] = MENU_ITEMS
    .filter((m) => !m.perm || permissions.includes(m.perm))
    .map((m) => {
      const { key, icon, label, children } = m;
      return children
        ? { key, icon, label, children: children.map((c) => ({ key: c.key, label: c.label })) }
        : { key, icon, label };
    });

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
