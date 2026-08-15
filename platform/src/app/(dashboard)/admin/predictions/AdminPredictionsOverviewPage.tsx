"use client";
import { useEffect, useState } from "react";
import { Card, Col, Row, Space, Statistic, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";

interface ModelArtifactRow {
  version: string;
  trainStart: string;
  trainEnd: string;
  trainDate: string;
  accuracy: number | null;
  macroF1: number | null;
  featureImportance: string | null;
  artifactPath: string;
  isActive: number;
}

interface BacktestRunRow {
  runId: string;
  startDate: string;
  endDate: string;
  modelVersion: string;
  totalReturn: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  hitRate: number | null;
  detailPath: string | null;
}

interface OverviewResponse {
  models: ModelArtifactRow[];
  modelsCount: number;
  latestBacktest: BacktestRunRow[];
  backtestCount: number;
}

function formatPct(n: number | null): string {
  if (n == null) return "—";
  return `${(n * 100).toFixed(2)}%`;
}

export function AdminPredictionsOverviewPage() {
  const [models, setModels] = useState<ModelArtifactRow[]>([]);
  const [latestBacktest, setLatestBacktest] = useState<BacktestRunRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const r = await fetch("/api/admin/predictions");
        if (!r.ok) {
          const e = (await r.json().catch(() => ({}))) as { error?: string };
          setError(e.error ?? `HTTP ${r.status}`);
          return;
        }
        const d = (await r.json()) as OverviewResponse;
        setModels(d.models ?? []);
        setLatestBacktest(d.latestBacktest ?? []);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const activeModel = models.find((m) => m.isActive === 1) ?? models[0];

  const modelColumns: ColumnsType<ModelArtifactRow> = [
    {
      title: "版本",
      dataIndex: "version",
      width: 160,
      render: (v: string, row) => (
        <Space>
          <span>{v}</span>
          {row.isActive === 1 ? <Tag color="green">在用</Tag> : null}
        </Space>
      ),
    },
    { title: "训练开始", dataIndex: "trainStart", width: 110 },
    { title: "训练结束", dataIndex: "trainEnd", width: 110 },
    { title: "训练日", dataIndex: "trainDate", width: 110 },
    {
      title: "准确率",
      dataIndex: "accuracy",
      width: 100,
      render: (n: number | null) => formatPct(n),
    },
    {
      title: "Macro F1",
      dataIndex: "macroF1",
      width: 100,
      render: (n: number | null) => (n != null ? n.toFixed(3) : "—"),
    },
  ];

  const backtestColumns: ColumnsType<BacktestRunRow> = [
    { title: "Run ID", dataIndex: "runId", width: 200 },
    { title: "模型", dataIndex: "modelVersion", width: 160 },
    { title: "回测开始", dataIndex: "startDate", width: 110 },
    { title: "回测结束", dataIndex: "endDate", width: 110 },
    {
      title: "总收益",
      dataIndex: "totalReturn",
      width: 100,
      render: (n: number | null) => formatPct(n),
    },
    {
      title: "Sharpe",
      dataIndex: "sharpe",
      width: 100,
      render: (n: number | null) => (n != null ? n.toFixed(2) : "—"),
    },
    {
      title: "最大回撤",
      dataIndex: "maxDrawdown",
      width: 100,
      render: (n: number | null) => formatPct(n),
    },
    {
      title: "胜率",
      dataIndex: "hitRate",
      width: 100,
      render: (n: number | null) => formatPct(n),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        预测管理 — 概览
      </Typography.Title>

      {error && <Typography.Text type="danger">加载失败: {error}</Typography.Text>}

      <Row gutter={16}>
        <Col span={6}>
          <Card>
            <Statistic
              title="模型版本"
              value={models.length}
              suffix="个"
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="在用模型"
              value={activeModel?.version ?? "—"}
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="回测运行"
              value={latestBacktest.length}
              suffix="次"
            />
          </Card>
        </Col>
        <Col span={6}>
          <Card>
            <Statistic
              title="在用模型准确率"
              value={activeModel?.accuracy != null ? formatPct(activeModel.accuracy) : "—"}
            />
          </Card>
        </Col>
      </Row>

      <Card title="模型产物 (近 10)">
        <Table
          rowKey="version"
          dataSource={models}
          columns={modelColumns}
          loading={loading}
          pagination={false}
          size="small"
        />
      </Card>

      <Card title="最近回测 (近 5)">
        <Table
          rowKey="runId"
          dataSource={latestBacktest}
          columns={backtestColumns}
          loading={loading}
          pagination={false}
          size="small"
        />
      </Card>
    </Space>
  );
}
