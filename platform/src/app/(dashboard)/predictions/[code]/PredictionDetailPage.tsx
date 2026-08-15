"use client";
import { useEffect, useState } from "react";
import { Card, Col, Row, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";

interface PredictionHistoryRow {
  tradeDate: string;
  predClass: "strong" | "mid" | "weak";
  probaStrong: number;
  probaMid: number;
  probaWeak: number;
  modelVersion: string;
  topFeatures: string | null;
  createdAt: string;
}

interface FactorRow {
  factorName: string;
  factorValue: number | null;
  factorZscore: number | null;
  dimension: string;
}

interface PredictionDetailResponse {
  code: string;
  count: number;
  history: PredictionHistoryRow[];
}

interface FactorDetailResponse {
  code: string;
  date: string;
  count: number;
  factors: FactorRow[];
}

const CLASS_LABEL: Record<PredictionHistoryRow["predClass"], string> = {
  strong: "强势",
  mid: "中性",
  weak: "弱势",
};

const CLASS_COLOR: Record<PredictionHistoryRow["predClass"], string> = {
  strong: "red",
  mid: "blue",
  weak: "green",
};

const DIMENSION_LABEL: Record<string, string> = {
  sentiment: "情绪",
  technical: "技术",
  capital: "资金",
  external: "外部",
  a_share_specific: "A 股特定",
};

function formatPct(n: number): string {
  return `${(n * 100).toFixed(1)}%`;
}

export function PredictionDetailPage({ code }: { code: string }) {
  const [history, setHistory] = useState<PredictionHistoryRow[]>([]);
  const [factors, setFactors] = useState<FactorRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [loadingFactors, setLoadingFactors] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      setLoadingHistory(true);
      try {
        const r = await fetch(`/api/predictions/${encodeURIComponent(code)}?limit=90`);
        if (!r.ok) {
          const e = (await r.json().catch(() => ({}))) as { error?: string };
          setError(e.error ?? `HTTP ${r.status}`);
          return;
        }
        const d = (await r.json()) as PredictionDetailResponse;
        setHistory(d.history ?? []);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoadingHistory(false);
      }
    })();
  }, [code]);

  useEffect(() => {
    void (async () => {
      setLoadingFactors(true);
      try {
        const r = await fetch(`/api/predictions/factors/${encodeURIComponent(code)}`);
        if (!r.ok) {
          const e = (await r.json().catch(() => ({}))) as { error?: string };
          setError(e.error ?? `HTTP ${r.status}`);
          return;
        }
        const d = (await r.json()) as FactorDetailResponse;
        setFactors(d.factors ?? []);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoadingFactors(false);
      }
    })();
  }, [code]);

  const historyColumns: ColumnsType<PredictionHistoryRow> = [
    { title: "交易日", dataIndex: "tradeDate", width: 110 },
    {
      title: "预测类别",
      dataIndex: "predClass",
      width: 100,
      render: (c: PredictionHistoryRow["predClass"]) => (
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
    { title: "模型版本", dataIndex: "modelVersion", width: 140 },
  ];

  const factorColumns: ColumnsType<FactorRow> = [
    { title: "因子", dataIndex: "factorName", width: 220 },
    {
      title: "维度",
      dataIndex: "dimension",
      width: 100,
      render: (d: string) => DIMENSION_LABEL[d] ?? d,
    },
    {
      title: "原始值",
      dataIndex: "factorValue",
      width: 110,
      render: (v: number | null) => (v != null ? v.toFixed(4) : "—"),
    },
    {
      title: "Z-score",
      dataIndex: "factorZscore",
      width: 100,
      render: (v: number | null) => (v != null ? v.toFixed(2) : "—"),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        预测明细 — {code}
      </Typography.Title>

      {error && (
        <Typography.Text type="danger">加载失败: {error}</Typography.Text>
      )}

      <Card
        size="small"
        title={`历史预测 (近 90 个交易日, ${history.length})`}
      >
        <Table
          rowKey={(r) => r.tradeDate}
          dataSource={history}
          columns={historyColumns}
          loading={loadingHistory}
          pagination={false}
          size="small"
        />
      </Card>

      <Card size="small" title={`当日因子 (${factors.length})`}>
        <Table
          rowKey={(r) => r.factorName}
          dataSource={factors}
          columns={factorColumns}
          loading={loadingFactors}
          pagination={false}
          size="small"
        />
      </Card>
    </Space>
  );
}
