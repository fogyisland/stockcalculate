"use client";
import { useEffect, useState, useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  Alert,
  Button,
  Card,
  Col,
  Row,
  Space,
  Spin,
  Statistic,
  Table,
  Typography,
  message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import EquityCurveChart from "@/components/(dashboard)/EquityCurveChart";
import DrawdownChart from "@/components/(dashboard)/DrawdownChart";
import type {
  BacktestDetailResponse,
  EquityPoint,
  TradeRow,
} from "@/lib/backtest-types";

function formatPct(n: number | null): string {
  return n === null ? "—" : `${(n * 100).toFixed(2)}%`;
}

function formatNum(n: number | null, digits = 4): string {
  return n === null ? "—" : n.toFixed(digits);
}

function deriveEquity(trades: TradeRow[]): EquityPoint[] {
  if (!trades || trades.length === 0) return [];
  const sorted = [...trades].sort((a, b) =>
    a.tradeDate.localeCompare(b.tradeDate)
  );
  const points: EquityPoint[] = [];
  let equity = 1;
  let peak = 1;
  for (const t of sorted) {
    // Long-only default: side === -1 (short) inverts the return sign.
    const signedRet = t.side === -1 ? -t.ret : t.ret;
    equity *= 1 + signedRet;
    if (equity > peak) peak = equity;
    const drawdown = peak > 0 ? equity / peak - 1 : 0;
    points.push({
      date: t.tradeDate,
      cumRet: equity - 1,
      drawdown,
    });
  }
  return points;
}

export function BacktestDetailPage() {
  const params = useParams<{ id: string }>();
  const runId = params?.id ?? "";
  const router = useRouter();
  const [data, setData] = useState<BacktestDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!runId) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const r = await fetch(`/api/backtest/${runId}`);
        if (cancelled) return;
        if (r.status === 404) {
          setError("回测不存在或无权访问");
          return;
        }
        if (!r.ok) {
          const e = (await r.json().catch(() => ({}))) as { error?: string };
          const msg = e.error ?? `HTTP ${r.status}`;
          setError(msg);
          message.error(`加载失败: ${msg}`);
          return;
        }
        const d = (await r.json()) as BacktestDetailResponse;
        setData(d);
      } catch (e) {
        if (cancelled) return;
        const msg = (e as Error).message;
        setError(msg);
        message.error(`加载失败: ${msg}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const equityPoints = useMemo(
    () => (data ? deriveEquity(data.trades) : []),
    [data]
  );

  if (loading) {
    return (
      <div style={{ padding: 48, textAlign: "center" }}>
        <Spin tip="加载中…" />
      </div>
    );
  }

  if (error) {
    return (
      <Card>
        <Space direction="vertical" size="middle" style={{ width: "100%" }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            回测详情
          </Typography.Title>
          <Alert
            type="error"
            showIcon
            message="加载失败"
            description={error}
          />
          <Button onClick={() => router.push("/backtest")}>
            返回列表
          </Button>
        </Space>
      </Card>
    );
  }

  if (!data) {
    return null;
  }

  const { run, trades, isSingleDay } = data;

  const tradeColumns: ColumnsType<TradeRow> = [
    { title: "日期", dataIndex: "tradeDate", width: 110, sorter: (a, b) => a.tradeDate.localeCompare(b.tradeDate) },
    { title: "代码", dataIndex: "code", width: 100, sorter: (a, b) => a.code.localeCompare(b.code) },
    {
      title: "方向",
      dataIndex: "side",
      width: 80,
      render: (s: number) => (s === 1 ? "多" : s === -1 ? "空" : String(s)),
    },
    {
      title: "收益",
      dataIndex: "ret",
      width: 100,
      sorter: (a, b) => a.ret - b.ret,
      render: (v: number) => formatPct(v),
    },
    {
      title: "强信号概率",
      dataIndex: "probaStrong",
      width: 120,
      render: (v: number | null) => (v === null ? "—" : v.toFixed(2)),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <Space style={{ justifyContent: "space-between", width: "100%" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          回测详情 · {run.runId.slice(0, 16)}…
        </Typography.Title>
        <Button onClick={() => router.push("/backtest")}>
          返回列表
        </Button>
      </Space>

      {isSingleDay && (
        <Alert
          type="warning"
          showIcon
          message="单日回测 (v1)"
          description="1 decision date · 需 30+ 日才有统计意义"
        />
      )}

      <Card size="small">
        <Row gutter={16}>
          <Col span={4}>
            <Statistic title="总收益" value={run.totalReturn ?? 0} formatter={() => formatPct(run.totalReturn)} />
          </Col>
          <Col span={4}>
            <Statistic title="Sharpe" value={run.sharpe ?? 0} formatter={() => formatNum(run.sharpe)} />
          </Col>
          <Col span={4}>
            <Statistic title="最大回撤" value={run.maxDrawdown ?? 0} formatter={() => formatPct(run.maxDrawdown)} />
          </Col>
          <Col span={4}>
            <Statistic title="命中率" value={run.hitRate ?? 0} formatter={() => formatPct(run.hitRate)} />
          </Col>
          <Col span={4}>
            <Statistic title="胜率" value={run.winRate ?? 0} formatter={() => formatPct(run.winRate)} />
          </Col>
          <Col span={4}>
            <Statistic title="交易数" value={run.tradeCount} />
          </Col>
        </Row>
      </Card>

      <Card size="small" title="资金曲线">
        {equityPoints.length === 0 ? (
          <Typography.Text type="secondary">暂无交易记录</Typography.Text>
        ) : (
          <EquityCurveChart points={equityPoints} />
        )}
      </Card>

      <Card size="small" title="回撤曲线">
        {equityPoints.length === 0 ? (
          <Typography.Text type="secondary">暂无交易记录</Typography.Text>
        ) : (
          <DrawdownChart points={equityPoints} />
        )}
      </Card>

      <Card size="small" title={`交易明细 (${trades.length})`}>
        <Table
          rowKey={(r) => `${r.tradeDate}_${r.code}`}
          dataSource={trades}
          columns={tradeColumns}
          size="small"
          pagination={{ pageSize: 20, showSizeChanger: false }}
          locale={{ emptyText: "暂无交易记录" }}
        />
      </Card>
    </Space>
  );
}