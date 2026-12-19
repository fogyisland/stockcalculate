"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Modal, Spin } from "antd";
import {
  CloudDownloadOutlined,
  DashboardOutlined,
  DatabaseOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  FilterOutlined,
  FundProjectionScreenOutlined,
  GlobalOutlined,
  IdcardOutlined,
  LineChartOutlined,
  ScheduleOutlined,
  SearchOutlined,
  SettingOutlined,
  StockOutlined,
  TeamOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

interface NavTarget {
  href: string;
  label: string;
  keywords: string;
  group: string;
  icon: ReactNode;
  perm?: string;
}

const NAV_TARGETS: NavTarget[] = [
  { href: "/dashboard", label: "平台概览", keywords: "dashboard gailan 首页", group: "工作台", icon: <DashboardOutlined /> },
  { href: "/data", label: "数据浏览", keywords: "data shuju kline k线 股票", group: "研究分析", icon: <DatabaseOutlined />, perm: "data:read" },
  { href: "/realtime", label: "实时行情", keywords: "realtime shishi hangqing 自选", group: "研究分析", icon: <ThunderboltOutlined />, perm: "realtime:read" },
  { href: "/screener", label: "选股器", keywords: "screener xuangu 梅花", group: "研究分析", icon: <FilterOutlined />, perm: "screener:run" },
  { href: "/backtest", label: "回测", keywords: "backtest huice 策略", group: "研究分析", icon: <FundProjectionScreenOutlined />, perm: "backtest:run" },
  { href: "/predictions", label: "预测", keywords: "predictions yuce 模型", group: "研究分析", icon: <LineChartOutlined />, perm: "report:export" },
  { href: "/jobs", label: "采集管理", keywords: "jobs caiji renwu 下载", group: "数据与运营", icon: <CloudDownloadOutlined />, perm: "job:run" },
  { href: "/reports", label: "报告中心", keywords: "reports baogao pdf csv xlsx", group: "数据与运营", icon: <FileTextOutlined />, perm: "report:export" },
  { href: "/admin/reports", label: "报告调度", keywords: "schedule diaodu cron", group: "数据与运营", icon: <ScheduleOutlined />, perm: "report:config" },
  { href: "/users", label: "用户管理", keywords: "users yonghu 权限", group: "数据与运营", icon: <TeamOutlined />, perm: "admin:user" },
  { href: "/admin/realtime", label: "行情守护", keywords: "daemon shouhu", group: "管理配置", icon: <ThunderboltOutlined />, perm: "report:config" },
  { href: "/admin/network", label: "网络代理", keywords: "network proxy daili", group: "管理配置", icon: <GlobalOutlined />, perm: "report:config" },
  { href: "/admin/init", label: "数据初始化", keywords: "init chushihua seed", group: "管理配置", icon: <DatabaseOutlined />, perm: "report:config" },
  { href: "/admin/env", label: "环境初始化", keywords: "env huanjing venv pip python", group: "管理配置", icon: <SettingOutlined />, perm: "report:config" },
  { href: "/admin/predictions", label: "预测管理", keywords: "admin predictions 模型管理", group: "管理配置", icon: <ExperimentOutlined />, perm: "report:config" },
  { href: "/admin/predictions/operations", label: "预测触发操作", keywords: "operations train predict", group: "管理配置", icon: <ExperimentOutlined />, perm: "report:config" },
  { href: "/admin/factors", label: "因子目录", keywords: "factors yinzi catalog", group: "管理配置", icon: <ExperimentOutlined />, perm: "report:config" },
  { href: "/admin/factors/correlation", label: "因子相关性矩阵", keywords: "correlation xiangguanxing", group: "管理配置", icon: <ExperimentOutlined />, perm: "report:config" },
  { href: "/admin/factors/runs", label: "因子运行历史", keywords: "factor runs lishi", group: "管理配置", icon: <ExperimentOutlined />, perm: "report:config" },
  { href: "/me", label: "个人资料", keywords: "me profile geren 密码", group: "账号", icon: <IdcardOutlined /> },
];

interface StockHit {
  code: string;
  name: string;
  market: string;
}

interface CommandItem {
  key: string;
  href: string;
  label: string;
  sub?: string;
  group: string;
  icon: ReactNode;
}

interface Props {
  permissions: string[];
}

export function CommandPalette({ permissions }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [stocks, setStocks] = useState<StockHit[]>([]);
  const [searchingStocks, setSearchingStocks] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const canReadData = permissions.includes("data:read");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setStocks([]);
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open || !canReadData) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setStocks([]);
      setSearchingStocks(false);
      return;
    }
    const controller = new AbortController();
    setSearchingStocks(true);
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const res = await fetch(
            `/api/stocks?q=${encodeURIComponent(trimmed)}&page=1&pageSize=6`,
            { signal: controller.signal, cache: "no-store" }
          );
          if (!res.ok) {
            setStocks([]);
            return;
          }
          const data = (await res.json()) as { items?: StockHit[] };
          if (!controller.signal.aborted) {
            setStocks(Array.isArray(data.items) ? data.items : []);
          }
        } catch {
          if (!controller.signal.aborted) setStocks([]);
        } finally {
          if (!controller.signal.aborted) setSearchingStocks(false);
        }
      })();
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, canReadData]);

  const navItems = useMemo<CommandItem[]>(() => {
    const q = query.trim().toLowerCase();
    return NAV_TARGETS.filter((target) => !target.perm || permissions.includes(target.perm))
      .filter((target) => {
        if (!q) return true;
        return (
          target.label.toLowerCase().includes(q) ||
          target.href.toLowerCase().includes(q) ||
          target.keywords.toLowerCase().includes(q)
        );
      })
      .map((target) => ({
        key: `nav:${target.href}`,
        href: target.href,
        label: target.label,
        sub: target.href,
        group: target.group,
        icon: target.icon,
      }));
  }, [permissions, query]);

  const stockItems = useMemo<CommandItem[]>(
    () =>
      stocks.map((s) => ({
        key: `stock:${s.code}`,
        href: `/data/${encodeURIComponent(s.code)}`,
        label: `${s.name}（${s.code}）`,
        sub: `${s.market} · K线`,
        group: "股票标的",
        icon: <StockOutlined />,
      })),
    [stocks]
  );

  const allItems = useMemo(() => [...stockItems, ...navItems], [stockItems, navItems]);

  useEffect(() => {
    setActiveIndex(0);
  }, [allItems.length, query]);

  const navigate = useCallback(
    (href: string) => {
      setOpen(false);
      router.push(href);
    },
    [router]
  );

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (allItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % allItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + allItems.length) % allItems.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const chosen = allItems[activeIndex];
      if (chosen) navigate(chosen.href);
    }
  };

  let runningIdx = -1;
  const groups = useMemo(() => {
    const map = new Map<string, CommandItem[]>();
    for (const item of allItems) {
      const list = map.get(item.group) ?? [];
      list.push(item);
      map.set(item.group, list);
    }
    return Array.from(map.entries());
  }, [allItems]);

  return (
    <>
      <button
        type="button"
        className="cmdk-trigger"
        onClick={() => setOpen(true)}
        aria-label="快速跳转或搜索股票（Ctrl+K）"
      >
        <SearchOutlined />
        <span className="cmdk-trigger-label">快速跳转 / 搜股票</span>
        <kbd className="cmdk-kbd">Ctrl K</kbd>
      </button>

      <Modal
        open={open}
        onCancel={() => setOpen(false)}
        footer={null}
        closable={false}
        width={540}
        className="cmdk-modal"
        destroyOnHidden
      >
        <div className="cmdk-search-bar">
          <SearchOutlined style={{ color: "var(--muted)", fontSize: 15 }} />
          <input
            ref={inputRef}
            className="cmdk-search-input"
            placeholder={
              canReadData
                ? "输入页面名称、代码或股票名称（如 600519、回测）…"
                : "输入页面名称快速跳转…"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          {searchingStocks ? <Spin size="small" /> : <kbd className="cmdk-kbd">ESC</kbd>}
        </div>

        <div className="cmdk-list" role="listbox" aria-label="快捷导航结果">
          {groups.length === 0 ? (
            <div className="cmdk-empty">
              {searchingStocks ? "正在搜索标的…" : "没有匹配的页面或股票"}
            </div>
          ) : (
            groups.map(([groupName, items]) => (
              <div key={groupName}>
                <div className="cmdk-group-label">{groupName}</div>
                {items.map((item) => {
                  runningIdx += 1;
                  const idx = runningIdx;
                  const isActive = idx === activeIndex;
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`cmdk-item${isActive ? " is-active" : ""}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => navigate(item.href)}
                    >
                      <span className="cmdk-item-left">
                        <span className="cmdk-item-icon">{item.icon}</span>
                        <span>{item.label}</span>
                      </span>
                      {item.sub ? <span className="cmdk-item-sub">{item.sub}</span> : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="cmdk-foot">
          <span>↑↓ 选择 · Enter 跳转</span>
          <span>ESC 关闭</span>
        </div>
      </Modal>
    </>
  );
}
