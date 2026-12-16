"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Col, Row, Space, Statistic, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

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
  models?: ModelArtifactRow[];
  modelsCount?: number;
  latestBacktest?: BacktestRunRow[];
  backtestCount?: number;
  error?: string;
}

function formatPct(n: number | null): string {
  if (n == null) return "—";
  return `${(n * 100).toFixed(2)}%`;
}

export function AdminPredictionsOverviewPage() {
  const [models, setModels] = useState<ModelArtifactRow[]>([]);
  const [modelsCount, setModelsCount] = useState(0);
  const [latestBacktest, setLatestBacktest] = useState<BacktestRunRow[]>([]);
  const [backtestCount, setBacktestCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const r = await fetch("/api/admin/predictions", { cache: "no-store" });
      const d = (await r.json().catch(() => ({}))) as OverviewResponse;
      if (seq !== requestSeqRef.current) return;
      if (!r.ok) {
        throw new Error(apiErrorMessage(d.error, httpStatusFallback(r.status, "加载预测概览")));
      }
      const modelRows = Array.isArray(d.models) ? d.models : [];
      const backtestRows = Array.isArray(d.latestBacktest) ? d.latestBacktest : [];
      setModels(modelRows);
      setModelsCount(typeof d.modelsCount === "number" ? d.modelsCount : modelRows.length);
      setLatestBacktest(backtestRows);
      setBacktestCount(typeof d.backtestCount === "number" ? d.backtestCount : backtestRows.length);
      setError(null);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      console.error("load predictions overview failed:", e);
      setError(e instanceof Error ? e.message : "加载预测概览失败");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load]);

  const activeModel = models.find((m) => m.isActive === 1);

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

      {error ? (
        <Alert
          type="error"
          showIcon
          message="预测概览加载失败"
          description={error}
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}

      <Row gutter={[16, 16]}>
        <Col xs={12} md={6}>
          <Card>
            <Statistic title="模型版本" value={modelsCount} suffix="个" loading={loading && models.length === 0} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card>
            <Statistic title="在用模型" value={activeModel?.version ?? "—"} />
          </Card>
        </Col>
        <Col xs={12} md={6}>
          <Card>
            <Statistic
              title="回测运行"
              value={backtestCount}
              suffix="次"
              loading={loading && latestBacktest.length === 0}
            />
          </Card>
        </Col>
        <Col xs={12} md={6}>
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
          scroll={{ x: 700 }}
          locale={{ emptyText: error ? "加载失败，请重试" : "暂无模型产物" }}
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
          scroll={{ x: 900 }}
          locale={{ emptyText: error ? "加载失败，请重试" : "暂无回测记录" }}
        />
      </Card>
    </Space>
  );
}
