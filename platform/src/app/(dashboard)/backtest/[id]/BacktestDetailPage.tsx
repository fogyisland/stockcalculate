"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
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
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import EquityCurveChart from "@/components/(dashboard)/EquityCurveChart";
import DrawdownChart from "@/components/(dashboard)/DrawdownChart";
import type {
  BacktestDetailResponse,
  EquityPoint,
  TradeRow,
} from "@/lib/backtest-types";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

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
  const [data, setData] = useState<BacktestDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    if (!runId) {
      setLoading(false);
      setError("缺少回测编号，请从回测列表进入");
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/backtest/${encodeURIComponent(runId)}`, { cache: "no-store" });
      const payload = (await r.json().catch(() => ({}))) as Partial<BacktestDetailResponse> & {
        error?: string;
      };
      if (seq !== requestSeqRef.current) return;
      if (r.status === 404) {
        setError("回测不存在或无权访问");
        return;
      }
      if (!r.ok) {
        throw new Error(apiErrorMessage(payload.error, httpStatusFallback(r.status, "加载回测详情")));
      }
      setData(payload as BacktestDetailResponse);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      console.error("load backtest detail failed:", e);
      setError(e instanceof Error ? e.message : "加载回测详情失败");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [runId]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load]);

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
            action={
              <Button size="small" loading={loading} onClick={() => void load()}>
                重试
              </Button>
            }
          />
          <div>
            <Link href="/backtest">
              <Button>返回列表</Button>
            </Link>
          </div>
        </Space>
      </Card>
    );
  }

  if (!data) {
    return (
      <Card>
        <Alert type="warning" showIcon message="未获取到回测数据" />
      </Card>
    );
  }

  const { run, trades, isSingleDay } = data;

  const tradeColumns: ColumnsType<TradeRow> = [
    {
      title: "日期",
      dataIndex: "tradeDate",
      width: 110,
      sorter: (a, b) => a.tradeDate.localeCompare(b.tradeDate),
    },
    {
      title: "代码",
      dataIndex: "code",
      width: 100,
      sorter: (a, b) => a.code.localeCompare(b.code),
    },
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
      <Space style={{ justifyContent: "space-between", width: "100%" }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>
          回测详情 · {run.runId.length > 16 ? `${run.runId.slice(0, 16)}…` : run.runId}
        </Typography.Title>
        <Link href="/backtest">
          <Button>返回列表</Button>
        </Link>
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
        <Row gutter={[16, 16]}>
          <Col xs={12} sm={8} lg={4}>
            <Statistic
              title="总收益"
              value={run.totalReturn ?? 0}
              formatter={() => formatPct(run.totalReturn)}
            />
          </Col>
          <Col xs={12} sm={8} lg={4}>
            <Statistic
              title={<Tooltip title="年化夏普比率，衡量每单位波动风险的超额收益">Sharpe</Tooltip>}
              value={run.sharpe ?? 0}
              formatter={() => formatNum(run.sharpe)}
            />
          </Col>
          <Col xs={12} sm={8} lg={4}>
            <Statistic
              title="最大回撤"
              value={run.maxDrawdown ?? 0}
              formatter={() => formatPct(run.maxDrawdown)}
            />
          </Col>
          <Col xs={12} sm={8} lg={4}>
            <Statistic
              title={<Tooltip title="单笔收益超过 3% 的强势交易占比">命中率</Tooltip>}
              value={run.hitRate ?? 0}
              formatter={() => formatPct(run.hitRate)}
            />
          </Col>
          <Col xs={12} sm={8} lg={4}>
            <Statistic
              title={<Tooltip title="单笔收益为正（> 0%）的交易占比">胜率</Tooltip>}
              value={run.winRate ?? 0}
              formatter={() => formatPct(run.winRate)}
            />
          </Col>
          <Col xs={12} sm={8} lg={4}>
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
          rowKey={(r, index) => `${r.tradeDate}_${r.code}_${r.side}_${r.ret}_${index ?? 0}`}
          dataSource={trades}
          columns={tradeColumns}
          size="small"
          scroll={{ x: 560 }}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          locale={{ emptyText: "暂无交易记录" }}
        />
      </Card>
    </Space>
  );
}
