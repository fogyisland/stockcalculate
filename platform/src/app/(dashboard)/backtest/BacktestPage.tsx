"use client";
import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { Card, Space, Table, Typography, Button, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import BacktestTriggerForm from "@/components/(dashboard)/BacktestTriggerForm";
import type { BacktestRunRow, BacktestListResponse } from "@/lib/backtest-types";

function formatPct(n: number | null): string {
  return n === null ? "—" : `${(n * 100).toFixed(2)}%`;
}

function formatDate(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

function truncateRunId(id: string): string {
  return id.length > 30 ? `${id.slice(0, 30)}…` : id;
}

export function BacktestPage() {
  const router = useRouter();
  const [runs, setRuns] = useState<BacktestRunRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetch("/api/backtest?limit=20&page=1");
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        const msg = e.error ?? `HTTP ${r.status}`;
        setError(msg);
        message.error(`加载失败: ${msg}`);
        return;
      }
      const d = (await r.json()) as BacktestListResponse;
      setRuns(d.runs ?? []);
      setTotal(d.total ?? 0);
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      message.error(`加载失败: ${msg}`);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const columns: ColumnsType<BacktestRunRow> = [
    {
      title: "Run ID",
      dataIndex: "runId",
      width: 220,
      render: (id: string) => truncateRunId(id),
    },
    {
      title: "策略",
      dataIndex: "strategy",
      width: 160,
    },
    {
      title: "区间",
      width: 200,
      render: (_: unknown, row: BacktestRunRow) =>
        `${row.startDate} ~ ${row.endDate}`,
    },
    {
      title: "总收益",
      dataIndex: "totalReturn",
      width: 100,
      render: (n: number | null) => formatPct(n),
    },
    {
      title: "交易数",
      dataIndex: "tradeCount",
      width: 90,
      render: (n: number) => n.toString(),
    },
    {
      title: "创建时间",
      dataIndex: "createdAt",
      width: 150,
      render: (s: string) => formatDate(s),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        回测
      </Typography.Title>

      <Card size="small" title="提交新回测">
        <BacktestTriggerForm />
      </Card>

      <Card
        size="small"
        title={`历史回测 (${total})`}
        extra={
          <Button size="small" onClick={load} loading={loading}>
            刷新
          </Button>
        }
      >
        {error && (
          <Typography.Text type="danger">加载失败: {error}</Typography.Text>
        )}
        <Table
          rowKey="runId"
          dataSource={runs}
          columns={columns}
          loading={loading}
          pagination={false}
          size="small"
          locale={{ emptyText: "还没有回测记录" }}
          onRow={(row) => ({
            onClick: () => router.push(`/backtest/${row.runId}`),
            style: { cursor: "pointer" },
          })}
        />
      </Card>
    </Space>
  );
}