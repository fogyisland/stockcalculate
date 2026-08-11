"use client";
import { useEffect, useState, useCallback } from "react";
import {
  Card,
  Row,
  Col,
  Statistic,
  Space,
  Table,
  Tag,
  Progress,
  Button,
  Typography,
  Spin,
  message
} from "antd";
import type { TableProps } from "antd";
import {
  StockOutlined,
  DatabaseOutlined,
  ClockCircleOutlined,
  CloudDownloadOutlined
} from "@ant-design/icons";
import Link from "next/link";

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

const TASK_LABELS: Record<string, string> = {
  stock_list: "股票列表",
  daily: "日线",
  minute: "分钟线",
  adjust_factors: "复权因子"
};

const STATUS_COLORS: Record<string, string> = {
  pending: "default",
  running: "processing",
  done: "success",
  failed: "error"
};

export function DashboardOverview() {
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const r = await fetch("/api/dashboard/stats");
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const d: DashboardStats = await r.json();
      setStats(d);
    } catch (err) {
      console.error("dashboard refresh failed:", err);
      message.error("加载概览失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(refresh, 30_000);
    return () => clearInterval(id);
  }, [refresh]);

  if (loading || !stats) {
    return (
      <div style={{ textAlign: "center", padding: 80 }}>
        <Spin size="large" />
      </div>
    );
  }

  const total = stats.totalStocks || 1;
  const lastDaily = stats.lastDailyDate ?? "—";
  const lastMinute = stats.lastMinuteDate ?? "—";
  const marketSubtitle = `上交所 ${stats.byMarket.sh} / 深交所 ${stats.byMarket.sz} / 北交所 ${stats.byMarket.bj}`;

  const jobsColumns: TableProps<JobRecord>["columns"] = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "任务",
      dataIndex: "taskName",
      width: 110,
      render: (v: string) => TASK_LABELS[v] ?? v
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 90,
      render: (v: string) => <Tag color={STATUS_COLORS[v]}>{v}</Tag>
    },
    {
      title: "开始",
      dataIndex: "startedAt",
      width: 170,
      render: (v: string | null) => (v ? new Date(v).toLocaleString() : "-")
    },
    {
      title: "结束",
      dataIndex: "finishedAt",
      width: 170,
      render: (v: string | null) => (v ? new Date(v).toLocaleString() : "-")
    }
  ];

  const markets = [
    { key: "sh" as const, label: "上交所", color: "#1677ff" },
    { key: "sz" as const, label: "深交所", color: "#52c41a" },
    { key: "bj" as const, label: "北交所", color: "#faad14" }
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="large">
      <Typography.Title level={3} style={{ margin: 0 }}>平台概览</Typography.Title>

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} md={6}>
          <Card>
            <Statistic
              title="总股票数"
              value={stats.totalStocks}
              prefix={<StockOutlined />}
            />
            <div style={{ marginTop: 8, color: "#8c8c8c", fontSize: 12 }}>
              {marketSubtitle}
            </div>
          </Card>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Card>
            <Statistic
              title="日线数据"
              value={stats.withDaily}
              prefix={<DatabaseOutlined />}
            />
            <div style={{ marginTop: 8, color: "#8c8c8c", fontSize: 12 }}>
              最新: {lastDaily}
            </div>
          </Card>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Card>
            <Statistic
              title="复权因子"
              value={stats.withAdjust}
              prefix={<DatabaseOutlined />}
            />
            <div style={{ marginTop: 8, color: "#8c8c8c", fontSize: 12 }}>
              分钟线最新: {lastMinute}
            </div>
          </Card>
        </Col>
        <Col xs={24} sm={12} md={6}>
          <Card>
            <Statistic
              title="运行中任务"
              value={stats.runningJobs}
              prefix={<CloudDownloadOutlined />}
            />
            <div style={{ marginTop: 8, color: "#8c8c8c", fontSize: 12 }}>
              {stats.jobTotals.done} done / {stats.jobTotals.failed} failed
            </div>
          </Card>
        </Col>
      </Row>

      <Card
        title="最近任务"
        extra={
          <Link href="/jobs">
            <Button type="link">跳到 /jobs →</Button>
          </Link>
        }
      >
        <Table<JobRecord>
          rowKey="id"
          dataSource={stats.recentJobs}
          columns={jobsColumns}
          pagination={false}
          size="small"
          locale={{ emptyText: "暂无任务" }}
        />
      </Card>

      <Row gutter={[16, 16]}>
        {markets.map(m => {
          const count = stats.byMarket[m.key];
          const percent = total > 0 ? Math.round((count / total) * 100) : 0;
          return (
            <Col xs={24} sm={8} key={m.key}>
              <Card title={`${m.label} (SH/SZ/BJ → ${m.key.toUpperCase()})`}>
                <Statistic title="股票数" value={count} prefix={<StockOutlined />} />
                <Progress
                  percent={percent}
                  strokeColor={m.color}
                  format={p => `${p}%`}
                  style={{ marginTop: 12 }}
                />
              </Card>
            </Col>
          );
        })}
      </Row>

      <div style={{ color: "#bfbfbf", fontSize: 12, textAlign: "center" }}>
        <ClockCircleOutlined /> 每 30 秒自动刷新
      </div>
    </Space>
  );
}
