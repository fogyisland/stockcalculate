"use client";
import { useEffect, useMemo, useState } from "react";
import { Button, Layout, Menu, Tooltip } from "antd";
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
  ExperimentOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  DashboardOutlined,
  GlobalOutlined,
  SettingOutlined
} from "@ant-design/icons";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { MenuProps } from "antd";
import { BrandMark } from "@/components/BrandMark";
import { CommandPalette } from "@/components/CommandPalette";
import { UserMenu } from "@/components/UserMenu";

interface MenuItemDef {
  key: string;
  icon?: React.ReactNode;
  label: React.ReactNode;
  perm?: string;
  children?: MenuItemDef[];
}

interface MenuGroupDef {
  key: string;
  label: string;
  items: MenuItemDef[];
}

const MENU_GROUPS: MenuGroupDef[] = [
  {
    key: "workspace",
    label: "工作台",
    items: [
      { key: "/dashboard", icon: <DashboardOutlined />, label: <Link href="/dashboard">概览</Link> }
    ]
  },
  {
    key: "research",
    label: "研究分析",
    items: [
      {
        key: "/data",
        icon: <DatabaseOutlined />,
        label: <Link href="/data">数据浏览</Link>,
        perm: "data:read"
      },
      {
        key: "/realtime",
        icon: <ThunderboltOutlined />,
        label: <Link href="/realtime">实时行情</Link>,
        perm: "realtime:read"
      },
      {
        key: "/screener",
        icon: <FilterOutlined />,
        label: <Link href="/screener">选股器</Link>,
        perm: "screener:run"
      },
      {
        key: "/backtest",
        icon: <FundProjectionScreenOutlined />,
        label: <Link href="/backtest">回测</Link>,
        perm: "backtest:run"
      },
      {
        key: "/predictions",
        icon: <LineChartOutlined />,
        label: <Link href="/predictions">预测</Link>,
        perm: "report:export"
      }
    ]
  },
  {
    key: "operations",
    label: "数据与运营",
    items: [
      {
        key: "/jobs",
        icon: <CloudDownloadOutlined />,
        label: <Link href="/jobs">采集管理</Link>,
        perm: "job:run"
      },
      {
        key: "/reports",
        icon: <FileTextOutlined />,
        label: <Link href="/reports">报告中心</Link>,
        perm: "report:export"
      },
      {
        key: "/admin/reports",
        icon: <ScheduleOutlined />,
        label: <Link href="/admin/reports">报告调度</Link>,
        perm: "report:config"
      },
      {
        key: "/users",
        icon: <TeamOutlined />,
        label: <Link href="/users">用户管理</Link>,
        perm: "admin:user"
      }
    ]
  },
  {
    key: "admin",
    label: "管理配置",
    items: [
      {
        key: "/admin/realtime",
        icon: <ThunderboltOutlined />,
        label: <Link href="/admin/realtime">行情守护</Link>,
        perm: "report:config"
      },
      {
        key: "/admin/network",
        icon: <GlobalOutlined />,
        label: <Link href="/admin/network">网络代理</Link>,
        perm: "report:config"
      },
      {
        key: "/admin/init",
        icon: <DatabaseOutlined />,
        label: <Link href="/admin/init">数据初始化</Link>,
        perm: "report:config"
      },
      {
        key: "/admin/env",
        icon: <SettingOutlined />,
        label: <Link href="/admin/env">环境初始化</Link>,
        perm: "report:config"
      },
      {
        key: "submenu:predictions",
        icon: <ExperimentOutlined />,
        label: <Link href="/admin/predictions">预测管理</Link>,
        perm: "report:config",
        children: [
          { key: "/admin/predictions", label: <Link href="/admin/predictions">概览</Link> },
          {
            key: "/admin/predictions/operations",
            label: <Link href="/admin/predictions/operations">触发操作</Link>
          }
        ]
      },
      {
        key: "submenu:factors",
        icon: <ExperimentOutlined />,
        label: <Link href="/admin/factors">因子分析</Link>,
        perm: "report:config",
        children: [
          { key: "/admin/factors", label: <Link href="/admin/factors">因子目录</Link> },
          {
            key: "/admin/factors/correlation",
            label: <Link href="/admin/factors/correlation">相关性矩阵</Link>
          },
          { key: "/admin/factors/runs", label: <Link href="/admin/factors/runs">运行历史</Link> }
        ]
      }
    ]
  }
];

interface PageTitleDef {
  prefix: string;
  title: string;
}

const PAGE_TITLES: PageTitleDef[] = [
  { prefix: "/dashboard", title: "平台概览" },
  { prefix: "/data", title: "数据浏览" },
  { prefix: "/realtime", title: "实时行情" },
  { prefix: "/screener", title: "选股器" },
  { prefix: "/backtest", title: "回测" },
  { prefix: "/predictions", title: "预测" },
  { prefix: "/jobs", title: "采集管理" },
  { prefix: "/reports", title: "报告中心" },
  { prefix: "/users", title: "用户管理" },
  { prefix: "/admin/reports", title: "报告调度" },
  { prefix: "/admin/realtime", title: "行情守护" },
  { prefix: "/admin/network", title: "网络代理" },
  { prefix: "/admin/init", title: "数据初始化" },
  { prefix: "/admin/predictions", title: "预测管理" },
  { prefix: "/admin/factors", title: "因子分析" },
  { prefix: "/me", title: "个人资料" }
];

function matchesPath(pathname: string, key: string): boolean {
  return pathname === key || pathname.startsWith(`${key}/`);
}

function collectLeafKeys(groups: MenuGroupDef[]): string[] {
  return groups.flatMap((group) =>
    group.items.flatMap((item) => (item.children ? item.children.map((child) => child.key) : [item.key]))
  );
}

function resolveSelectedKey(pathname: string): string {
  const matched = collectLeafKeys(MENU_GROUPS)
    .filter((key) => matchesPath(pathname, key))
    .sort((left, right) => right.length - left.length);
  return matched[0] ?? "";
}

function resolveOpenKeys(pathname: string): string[] {
  return MENU_GROUPS.flatMap((group) =>
    group.items
      .filter(
        (item) => item.children?.some((child) => matchesPath(pathname, child.key))
      )
      .map((item) => item.key)
  );
}

interface HeaderBreadcrumb {
  parent?: { href: string; label: string };
  title: string;
}

function resolveHeaderBreadcrumb(pathname: string): HeaderBreadcrumb {
  if (/^\/data\/[^/]+$/.test(pathname)) {
    return { parent: { href: "/data", label: "数据浏览" }, title: "K 线详情" };
  }
  if (/^\/backtest\/[^/]+$/.test(pathname)) {
    return { parent: { href: "/backtest", label: "回测" }, title: "回测详情" };
  }
  if (/^\/predictions\/[^/]+$/.test(pathname)) {
    return { parent: { href: "/predictions", label: "预测" }, title: "个股预测详情" };
  }
  if (pathname === "/admin/predictions/operations") {
    return { parent: { href: "/admin/predictions", label: "预测管理" }, title: "触发操作" };
  }
  if (pathname === "/admin/factors/correlation") {
    return { parent: { href: "/admin/factors", label: "因子分析" }, title: "相关性矩阵" };
  }
  if (pathname === "/admin/factors/runs") {
    return { parent: { href: "/admin/factors", label: "因子分析" }, title: "运行历史" };
  }
  if (/^\/admin\/factors\/[^/]+$/.test(pathname)) {
    return { parent: { href: "/admin/factors", label: "因子分析" }, title: "因子详情" };
  }
  const matched = PAGE_TITLES.filter((entry) => matchesPath(pathname, entry.prefix)).sort(
    (left, right) => right.prefix.length - left.prefix.length
  );
  return { title: matched[0]?.title ?? "A 股数据平台" };
}

function buildMenuItems(
  groups: MenuGroupDef[],
  permissions: string[]
): NonNullable<MenuProps["items"]> {
  const items: NonNullable<MenuProps["items"]> = [];
  for (const group of groups) {
    const visibleItems = group.items.filter(
      (item) => !item.perm || permissions.includes(item.perm)
    );
    if (visibleItems.length === 0) continue;
    items.push({
      type: "group",
      key: `group:${group.key}`,
      label: group.label,
      children: visibleItems.map((item) =>
        item.children
          ? {
              key: item.key,
              icon: item.icon,
              label: item.label,
              children: item.children.map((child) => ({ key: child.key, label: child.label }))
            }
          : { key: item.key, icon: item.icon, label: item.label }
      )
    });
  }
  return items;
}

interface Props {
  username: string;
  displayName: string | null;
  permissions: string[];
  children: React.ReactNode;
}

const SIDER_COLLAPSE_KEY = "stock_sider_collapsed";

export function DashboardShell({ username, displayName, permissions, children }: Props) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [openKeys, setOpenKeys] = useState<string[]>(() => resolveOpenKeys(pathname));

  useEffect(() => {
    // AntD's Sider breakpoint callback can fire after first paint; detect the
    // narrow viewport on mount so mobile starts with the drawer closed.
    if (window.matchMedia("(max-width: 991px)").matches) {
      setIsMobile(true);
      setCollapsed(true);
      return;
    }
    try {
      if (window.localStorage.getItem(SIDER_COLLAPSE_KEY) === "1") {
        setCollapsed(true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    const activeParents = resolveOpenKeys(pathname);
    setOpenKeys((previous) => Array.from(new Set([...previous, ...activeParents])));
    if (isMobile) setCollapsed(true);
  }, [pathname, isMobile]);

  useEffect(() => {
    if (!isMobile || collapsed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setCollapsed(true);
    };
    window.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isMobile, collapsed]);

  const menuItems = useMemo(() => buildMenuItems(MENU_GROUPS, permissions), [permissions]);
  const selectedKeys = useMemo(() => [resolveSelectedKey(pathname)], [pathname]);
  const breadcrumb = resolveHeaderBreadcrumb(pathname);

  const toggleSider = () => {
    setCollapsed((value) => {
      const next = !value;
      if (!isMobile) {
        try {
          window.localStorage.setItem(SIDER_COLLAPSE_KEY, next ? "1" : "0");
        } catch {
          // ignore storage errors
        }
      }
      return next;
    });
  };

  return (
    <Layout
      className={`app-shell${isMobile && !collapsed ? " app-shell-sider-open" : ""}`}
    >
      <a href="#app-main" className="skip-link">
        跳到主要内容
      </a>
      {isMobile && !collapsed ? (
        <div
          className="app-sider-backdrop"
          aria-hidden="true"
          onClick={() => setCollapsed(true)}
        />
      ) : null}
      <Layout.Sider
        id="app-nav-sider"
        aria-label="主导航"
        className="app-sider"
        width={232}
        collapsedWidth={0}
        collapsible
        collapsed={collapsed}
        trigger={null}
        breakpoint="lg"
        onBreakpoint={(broken) => {
          setIsMobile(broken);
          if (broken) {
            setCollapsed(true);
            return;
          }
          try {
            setCollapsed(window.localStorage.getItem(SIDER_COLLAPSE_KEY) === "1");
          } catch {
            setCollapsed(false);
          }
        }}
      >
        <Link
          href="/dashboard"
          className="app-brand"
          style={{ textDecoration: "none" }}
          onClick={() => {
            if (isMobile) setCollapsed(true);
          }}
        >
          <BrandMark size={32} />
          <span className="app-brand-text">
            <strong>A 股数据平台</strong>
            <small>量化研究终端</small>
          </span>
        </Link>
        <Menu
          className="app-menu"
          mode="inline"
          items={menuItems}
          selectedKeys={selectedKeys}
          openKeys={openKeys}
          onOpenChange={(keys) => setOpenKeys(keys)}
          onClick={() => {
            if (isMobile) setCollapsed(true);
          }}
        />
      </Layout.Sider>
      <Layout>
        <Layout.Header className="app-header">
          <div className="app-header-left">
            <Tooltip title={collapsed ? "展开导航" : "收起导航"}>
              <Button
                type="text"
                className="app-sider-toggle"
                aria-label={collapsed ? "展开导航" : "收起导航"}
                aria-expanded={!collapsed}
                aria-controls="app-nav-sider"
                icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                onClick={toggleSider}
              />
            </Tooltip>
            <div className="app-header-crumbs">
              {breadcrumb.parent ? (
                <>
                  <Link href={breadcrumb.parent.href} className="app-crumb-parent">
                    {breadcrumb.parent.label}
                  </Link>
                  <span className="app-crumb-sep" aria-hidden="true">
                    /
                  </span>
                </>
              ) : null}
              <span className="app-header-title">{breadcrumb.title}</span>
            </div>
          </div>
          <div className="app-header-right">
            <CommandPalette permissions={permissions} />
            <UserMenu username={username} displayName={displayName} />
          </div>
        </Layout.Header>
        <Layout.Content id="app-main" className="app-content" tabIndex={-1}>
          <div className="app-content-inner">{children}</div>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
