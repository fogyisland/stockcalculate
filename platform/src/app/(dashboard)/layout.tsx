import { redirect } from "next/navigation";
import { Layout, Menu } from "antd";
import {
  DatabaseOutlined,
  FilterOutlined,
  LineChartOutlined,
  FundProjectionScreenOutlined,
  ThunderboltOutlined,
  FileTextOutlined,
  CloudDownloadOutlined
} from "@ant-design/icons";
import Link from "next/link";
import { getCurrentUser } from "@/lib/auth";
import { UserMenu } from "@/components/UserMenu";

const { Header, Sider, Content } = Layout;

const MENU_ITEMS = [
  { key: "/dashboard", icon: <LineChartOutlined />, label: <Link href="/dashboard">概览</Link> },
  { key: "/data", icon: <DatabaseOutlined />, label: <Link href="/data">数据浏览</Link>, perm: "data:read" },
  { key: "/screener", icon: <FilterOutlined />, label: <Link href="/screener">选股器</Link>, perm: "screener:run" },
  { key: "/backtest", icon: <FundProjectionScreenOutlined />, label: <Link href="/backtest">回测</Link>, perm: "backtest:run" },
  { key: "/factors", icon: <LineChartOutlined />, label: <Link href="/factors">因子分析</Link>, perm: "factor:run" },
  { key: "/realtime", icon: <ThunderboltOutlined />, label: <Link href="/realtime">实时行情</Link>, perm: "realtime:read" },
  { key: "/jobs", icon: <CloudDownloadOutlined />, label: <Link href="/jobs">采集管理</Link>, perm: "job:run" },
  { key: "/reports", icon: <FileTextOutlined />, label: <Link href="/reports">报告中心</Link>, perm: "report:export" }
];

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/login");
  }

  const items = MENU_ITEMS.filter(m => !m.perm || user.permissions.includes(m.perm)).map(({ key, icon, label }) => ({
    key,
    icon,
    label
  }));

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Sider theme="dark" breakpoint="lg" collapsedWidth={0}>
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
      </Sider>
      <Layout>
        <Header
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
          <UserMenu username={user.username} displayName={user.displayName} />
        </Header>
        <Content style={{ padding: 24, background: "#f0f2f5" }}>{children}</Content>
      </Layout>
    </Layout>
  );
}
