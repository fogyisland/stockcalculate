"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Progress, Table } from "antd";
import type { TableProps } from "antd";
import {
  StockOutlined,
  DatabaseOutlined,
  CloudDownloadOutlined,
  ReloadOutlined,
  DatabaseFilled,
  FilterOutlined,
  FundProjectionScreenOutlined,
  ThunderboltOutlined
} from "@ant-design/icons";
import Link from "next/link";
import type { ReactNode } from "react";
import { httpStatusFallback } from "@/lib/ui-errors";

interface JobRecord {
  id: number;
  taskName: "stock_list" | "daily" | "minute" | "adjust_factors";
  status: "pending" | "running" | "done" | "failed";
  trigger: "manual" | "scheduled";
  cron: string | null;
  scheduledAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  total: number;
  done: number;
  failed: number;
  error: string | null;
  logTail: string;
  createdAt: string;
}

interface MarketBreakdown {
  sh: number;
  sz: number;
  bj: number;
}

interface DashboardStats {
  totalStocks: number;
  withDaily: number;
  withAdjust: number;
  lastDailyDate: string | null;
  lastMinuteDate: string | null;
  byMarket: MarketBreakdown;
  recentJobs: JobRecord[];
  runningJobs: number;
  jobTotals: { done: number; failed: number };
}

const TASK_LABELS: Record<JobRecord["taskName"], string> = {
  stock_list: "股票列表",
  daily: "日线",
  minute: "分钟线",
  adjust_factors: "复权因子"
};

const STATUS_META: Record<JobRecord["status"], { label: string; className: string }> = {
  pending: { label: "排队中", className: "" },
  running: { label: "运行中", className: "status-run" },
  done: { label: "已完成", className: "status-ok" },
  failed: { label: "失败", className: "status-fail" }
};

const MARKETS = [
  { key: "sh" as const, label: "上交所", code: "SH", color: "#146b55" },
  { key: "sz" as const, label: "深交所", code: "SZ", color: "#c79a4b" },
  { key: "bj" as const, label: "北交所", code: "BJ", color: "#3d6a86" }
];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatDateTime(value: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function percentOf(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.round((count / total) * 100));
}

interface KpiCardProps {
  icon: ReactNode;
  label: string;
  value: number;
  hint: string;
  tone?: "mint" | "gold" | "ink";
}

function KpiCard({ icon, label, value, hint, tone = "mint" }: KpiCardProps) {
  const toneClass = tone === "mint" ? "" : ` tone-${tone}`;
  return (
    <div className="kpi-card">
      <div className={`kpi-icon${toneClass}`}>{icon}</div>
      <div className="kpi-body">
        <div className="kpi-label">{label}</div>
        <div className="kpi-value">{value.toLocaleString("zh-CN")}</div>
        <div className="kpi-hint">{hint}</div>
      </div>
    </div>
  );
}

interface QuickLinkDef {
  href: string;
  icon: ReactNode;
  title: string;
  desc: string;
  permission: string;
}

const QUICK_LINKS: QuickLinkDef[] = [
  {
    href: "/data",
    icon: <DatabaseFilled />,
    title: "数据浏览",
    desc: "逐只查看 K 线与估值",
    permission: "data:read"
  },
  {
    href: "/screener",
    icon: <FilterOutlined />,
    title: "选股器",
    desc: "按行业与指标筛选标的",
    permission: "screener:run"
  },
  {
    href: "/backtest",
    icon: <FundProjectionScreenOutlined />,
    title: "回测",
    desc: "验证策略净值与回撤",
    permission: "backtest:run"
  },
  {
    href: "/realtime",
    icon: <ThunderboltOutlined />,
    title: "实时行情",
    desc: "盘中报价与分时",
    permission: "realtime:read"
  }
];

function CoveragePanel({ stats }: { stats: DashboardStats }) {
  const dailyPct = percentOf(stats.withDaily, stats.totalStocks);
  const adjustPct = percentOf(stats.withAdjust, stats.totalStocks);
  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">数据覆盖</h2>
        <span className="date-chip">{stats.totalStocks.toLocaleString("zh-CN")} 只标的</span>
      </div>
      <div className="coverage-list">
        <div>
          <div className="coverage-row-head">
            <span>日线行情</span>
            <span>
              {stats.withDaily.toLocaleString("zh-CN")} / {stats.totalStocks.toLocaleString("zh-CN")}（
              {dailyPct}%）
            </span>
          </div>
          <Progress
            percent={dailyPct}
            showInfo={false}
            strokeColor="#146b55"
            trailColor="#edf1ec"
          />
        </div>
        <div>
          <div className="coverage-row-head">
            <span>复权因子</span>
            <span>
              {stats.withAdjust.toLocaleString("zh-CN")} / {stats.totalStocks.toLocaleString("zh-CN")}（
              {adjustPct}%）
            </span>
          </div>
          <Progress
            percent={adjustPct}
            showInfo={false}
            strokeColor="#c79a4b"
            trailColor="#edf1ec"
          />
        </div>
      </div>
      <div className="date-grid">
        <div className="date-item">
          <div className="k">日线最新交易日</div>
          <span className="date-chip">{stats.lastDailyDate ?? "—"}</span>
        </div>
        <div className="date-item">
          <div className="k">分钟线最新日期</div>
          <span className="date-chip">{stats.lastMinuteDate ?? "—"}</span>
        </div>
      </div>
    </section>
  );
}

function QuickLinksPanel({ permissions }: { permissions: string[] }) {
  const allowed = QUICK_LINKS.filter((entry) => permissions.includes(entry.permission));
  return (
    <section className="panel">
      <div className="panel-head">
        <h2 className="panel-title">快捷入口</h2>
      </div>
      <div className="quick-grid">
        {allowed.map((entry) => (
          <Link href={entry.href} className="quick-link" key={entry.href}>
            <span className="quick-link-icon">{entry.icon}</span>
            <span>
              <span className="quick-link-title">{entry.title}</span>
              <span className="quick-link-desc" style={{ display: "block" }}>
                {entry.desc}
              </span>
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

interface MarketCardProps {
  label: string;
  code: string;
  count: number;
  total: number;
  color: string;
}

function MarketCard({ label, code, count, total, color }: MarketCardProps) {
  const pct = percentOf(count, total);
  return (
    <div className="market-card">
      <div className="market-card-head">
        <span className="market-name">{label}</span>
        <span className="market-code">{code}</span>
      </div>
      <div className="market-count">
        {count.toLocaleString("zh-CN")}
        <small>只</small>
      </div>
      <Progress percent={pct} strokeColor={color} trailColor="#edf1ec" format={(p) => `${p}%`} />
    </div>
  );
}

const JOB_COLUMNS: TableProps<JobRecord>["columns"] = [
  {
    title: "任务",
    dataIndex: "taskName",
    width: 120,
    render: (value: JobRecord["taskName"], row) => (
      <span>
        {TASK_LABELS[value] ?? value}
        <span style={{ color: "#98a59e", marginLeft: 6, fontSize: 12 }}>#{row.id}</span>
      </span>
    )
  },
  {
    title: "状态",
    dataIndex: "status",
    width: 110,
    render: (value: JobRecord["status"]) => {
      const meta = STATUS_META[value] ?? { label: value, className: "" };
      return (
        <span className={`status-pill ${meta.className}`}>
          <i />
          {meta.label}
        </span>
      );
    }
  },
  {
    title: "进度",
    dataIndex: "done",
    width: 130,
    render: (_value: number, row) => (
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>
        {row.done.toLocaleString("zh-CN")} / {row.total.toLocaleString("zh-CN")}
        {row.failed > 0 && <span style={{ color: "var(--up)", marginLeft: 6 }}>失败 {row.failed}</span>}
      </span>
    )
  },
  {
    title: "开始时间",
    dataIndex: "startedAt",
    width: 150,
    render: (value: string | null) => (
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{formatDateTime(value)}</span>
    )
  },
  {
    title: "结束时间",
    dataIndex: "finishedAt",
    width: 150,
    render: (value: string | null) => (
      <span style={{ fontFamily: "var(--font-mono)", fontSize: 12 }}>{formatDateTime(value)}</span>
    )
  }
];

export function DashboardOverview({ permissions = [] }: { permissions?: string[] }) {
  const { message } = App.useApp();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const lastFetchAtRef = useRef(0);

  const refresh = useCallback(
    async (manual = false) => {
      const seq = ++requestSeqRef.current;
      if (manual) setRefreshing(true);
      try {
        const response = await fetch("/api/dashboard/stats", { cache: "no-store" });
        if (!response.ok) throw new Error(httpStatusFallback(response.status, "加载概览"));
        const data: DashboardStats = await response.json();
        if (seq !== requestSeqRef.current) return;
        lastFetchAtRef.current = Date.now();
        setStats(data);
        setError(null);
        if (manual) message.success("数据已刷新");
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        console.error("dashboard refresh failed:", err);
        const detail = err instanceof Error ? err.message : "未知错误";
        setError(`概览数据加载失败（${detail}）`);
        if (manual) message.error("加载概览失败，请稍后重试");
      } finally {
        if (seq === requestSeqRef.current) {
          setLoading(false);
          if (manual) setRefreshing(false);
        }
      }
    },
    [message]
  );

  useEffect(() => {
    void refresh();
    const tick = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastFetchAtRef.current < 10_000) return;
      void refresh();
    };
    const timer = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [refresh]);

  if (!stats) {
    return (
      <div className="page-stack">
        <div className="page-head">
          <div>
            <h1 className="page-title">平台概览</h1>
            <p className="page-subtitle">数据、任务与市场覆盖一览</p>
          </div>
          {error ? (
            <div className="page-head-actions">
              <Button
                icon={<ReloadOutlined />}
                loading={loading || refreshing}
                onClick={() => void refresh(true)}
              >
                重试
              </Button>
            </div>
          ) : null}
        </div>
        {error ? (
          <Alert
            type="error"
            showIcon
            message="概览数据加载失败"
            description={error}
            action={
              <Button size="small" onClick={() => void refresh(true)}>
                重试
              </Button>
            }
          />
        ) : (
          <>
            <div className="kpi-grid" aria-busy="true" aria-label="正在加载平台概览">
              {[0, 1, 2, 3].map((slot) => (
                <div className="kpi-card kpi-skeleton" key={slot} style={{ minHeight: 112 }} />
              ))}
            </div>
            <div className="overview-split">
              <div className="panel kpi-skeleton" style={{ minHeight: 220 }} />
              <div className="panel kpi-skeleton" style={{ minHeight: 220 }} />
            </div>
          </>
        )}
      </div>
    );
  }

  const marketHint = `上交所 ${stats.byMarket.sh.toLocaleString("zh-CN")} · 深交所 ${stats.byMarket.sz.toLocaleString("zh-CN")} · 北交所 ${stats.byMarket.bj.toLocaleString("zh-CN")}`;

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">平台概览</h1>
          <p className="page-subtitle">数据覆盖、采集任务与市场分布一览</p>
        </div>
        <div className="page-head-actions">
          <span className="live-hint">
            <span className="live-dot" />
            每 30 秒自动刷新
          </span>
          <Button
            icon={<ReloadOutlined />}
            loading={refreshing}
            onClick={() => void refresh(true)}
          >
            刷新
          </Button>
        </div>
      </div>

      {error ? (
        <Alert
          type="warning"
          showIcon
          message="数据刷新失败，当前展示的是上次成功加载的结果"
          description={error}
          action={
            <Button size="small" onClick={() => void refresh(true)}>
              重试
            </Button>
          }
        />
      ) : null}

      <div className="kpi-grid">
        <KpiCard
          icon={<StockOutlined />}
          label="总股票数"
          value={stats.totalStocks}
          hint={marketHint}
        />
        <KpiCard
          icon={<DatabaseOutlined />}
          label="日线数据"
          value={stats.withDaily}
          hint={`最新交易日 ${stats.lastDailyDate ?? "—"}`}
        />
        <KpiCard
          icon={<DatabaseOutlined />}
          label="复权因子"
          value={stats.withAdjust}
          hint={`标的覆盖率 ${percentOf(stats.withAdjust, stats.totalStocks)}%`}
          tone="gold"
        />
        <KpiCard
          icon={<CloudDownloadOutlined />}
          label="运行中任务"
          value={stats.runningJobs}
          hint={`累计完成 ${stats.jobTotals.done} · 失败 ${stats.jobTotals.failed}`}
          tone="ink"
        />
      </div>

      <div className="overview-split">
        <CoveragePanel stats={stats} />
        <QuickLinksPanel permissions={permissions} />
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2 className="panel-title">最近任务</h2>
          {permissions.includes("job:run") ? (
            <Link href="/jobs">
              <Button type="link" size="small" style={{ paddingRight: 0 }}>
                查看全部任务
              </Button>
            </Link>
          ) : null}
        </div>
        <Table<JobRecord>
          rowKey="id"
          dataSource={stats.recentJobs}
          columns={JOB_COLUMNS}
          pagination={false}
          size="small"
          scroll={{ x: 680 }}
          locale={{ emptyText: "暂无采集任务" }}
        />
      </section>

      <div className="market-grid">
        {MARKETS.map((market) => (
          <MarketCard
            key={market.key}
            label={market.label}
            code={market.code}
            count={stats.byMarket[market.key]}
            total={stats.totalStocks}
            color={market.color}
          />
        ))}
      </div>
    </div>
  );
}
