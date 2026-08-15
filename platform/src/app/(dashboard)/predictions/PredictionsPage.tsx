"use client";
import { useEffect, useState, useCallback } from "react";
import { Card, Input, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import Link from "next/link";

interface PredictionRow {
  tradeDate: string;
  code: string;
  predClass: "strong" | "mid" | "weak";
  probaStrong: number;
  probaMid: number;
  probaWeak: number;
  modelVersion: string;
  topFeatures: string | null;
  createdAt: string;
}

interface PredictResponse {
  date: string;
  count: number;
  predictions: PredictionRow[];
}

const CLASS_LABEL: Record<PredictionRow["predClass"], string> = {
  strong: "强势",
  mid: "中性",
  weak: "弱势",
};

const CLASS_COLOR: Record<PredictionRow["predClass"], string> = {
  strong: "red",
  mid: "blue",
  weak: "green",
};

function formatPct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

export function PredictionsPage() {
  const [rows, setRows] = useState<PredictionRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [limit, setLimit] = useState<string>("50");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const lim = Math.min(200, Math.max(1, Number(limit) || 50));
    setLoading(true);
    setError(null);
    try {
      // No `date` param — the API normalizes to Beijing "today". Per the brief
      // this is acceptable for v1; a future date picker would hit the same
      // route with `?date=YYYYMMDD`.
      const r = await fetch(`/api/predictions?limit=${lim}`);
      if (!r.ok) {
        const e = (await r.json().catch(() => ({}))) as { error?: string };
        setError(e.error ?? `HTTP ${r.status}`);
        return;
      }
      const d = (await r.json()) as PredictResponse;
      setRows(d.predictions ?? []);
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg);
      message.error(`加载失败: ${msg}`);
    } finally {
      setLoading(false);
    }
  }, [limit]);

  useEffect(() => {
    void load();
  }, [load]);

  const columns: ColumnsType<PredictionRow> = [
    {
      title: "代码",
      dataIndex: "code",
      width: 100,
      render: (code: string) => <Link href={`/predictions/${code}`}>{code}</Link>,
    },
    {
      title: "预测类别",
      dataIndex: "predClass",
      width: 100,
      render: (c: PredictionRow["predClass"]) => (
        <Tag color={CLASS_COLOR[c]}>{CLASS_LABEL[c]}</Tag>
      ),
    },
    {
      title: "强势概率",
      dataIndex: "probaStrong",
      width: 100,
      render: (n: number) => formatPct(n),
      sorter: (a, b) => a.probaStrong - b.probaStrong,
      defaultSortOrder: "descend",
    },
    {
      title: "中性概率",
      dataIndex: "probaMid",
      width: 100,
      render: (n: number) => formatPct(n),
    },
    {
      title: "弱势概率",
      dataIndex: "probaWeak",
      width: 100,
      render: (n: number) => formatPct(n),
    },
    {
      title: "模型版本",
      dataIndex: "modelVersion",
      width: 140,
    },
    {
      title: "交易日",
      dataIndex: "tradeDate",
      width: 110,
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          预测结果
        </Typography.Title>
        <Space>
          <Input
            type="number"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            style={{ width: 80 }}
            min={1}
            max={200}
            placeholder="条数"
          />
        </Space>
      </Space>

      <Card
        size="small"
        title={rows.length > 0 ? `按强势概率排序 (${rows.length})` : "按强势概率排序"}
      >
        {error && (
          <Typography.Text type="danger">
            加载失败: {error}
          </Typography.Text>
        )}
        {!error && rows.length === 0 && !loading && (
          <Typography.Text type="secondary">
            暂无预测数据。可尝试点击"刷新"拉取最新结果，或前往
            <Link href="/admin/predictions/operations">触发操作</Link>
            手动重跑训练。
          </Typography.Text>
        )}
        <Table
          rowKey={(r) => `${r.tradeDate}-${r.code}`}
          dataSource={rows}
          columns={columns}
          loading={loading}
          pagination={false}
          size="small"
        />
      </Card>
    </Space>
  );
}
