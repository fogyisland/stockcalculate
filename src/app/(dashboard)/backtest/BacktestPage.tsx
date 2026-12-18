"use client";
import { useEffect, useState, useCallback, useRef } from "react";
import Link from "next/link";
import { Alert, Button, Card, Table } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import BacktestTriggerForm from "@/components/(dashboard)/BacktestTriggerForm";
import type { BacktestRunRow, BacktestListResponse } from "@/lib/backtest-types";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

const PAGE_SIZE = 20;

function formatPct(n: number | null): string {
  return n === null ? "—" : `${(n * 100).toFixed(2)}%`;
}

function formatLocalDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString("zh-CN", { hour12: false });
}

function truncateRunId(id: string): string {
  return id.length > 30 ? `${id.slice(0, 30)}…` : id;
}

export function BacktestPage() {
  const [runs, setRuns] = useState<BacktestRunRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const requestSeqRef = useRef(0);

  const load = useCallback(async (targetPage: number) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const r = await fetch(`/api/backtest?limit=${PAGE_SIZE}&page=${targetPage}`, {
        cache: "no-store",
      });
      const d = (await r.json().catch(() => ({}))) as Partial<BacktestListResponse> & {
        error?: string;
      };
      if (seq !== requestSeqRef.current) return;
      if (!r.ok) {
        throw new Error(apiErrorMessage(d.error, httpStatusFallback(r.status, "加载回测记录")));
      }
      setRuns(Array.isArray(d.runs) ? d.runs : []);
      setTotal(typeof d.total === "number" ? d.total : 0);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      console.error("load backtest runs failed:", e);
      setError(e instanceof Error ? e.message : "加载回测记录失败");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(page);
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load, page]);

  const columns: ColumnsType<BacktestRunRow> = [
    {
      title: "Run ID",
      dataIndex: "runId",
      width: 220,
      render: (id: string) => (
        <Link href={`/backtest/${encodeURIComponent(id)}`} title={id}>
          {truncateRunId(id)}
        </Link>
      ),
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
      width: 110,
      align: "right",
      render: (n: number | null) => {
        if (n === null) return <span className="muted tabular-num">—</span>;
        const tone = n > 0 ? "text-up" : n < 0 ? "text-down" : "";
        return (
          <span className={`tabular-num ${tone}`} style={{ fontWeight: 600 }}>
            {n > 0 ? "+" : ""}
            {formatPct(n)}
          </span>
        );
      },
    },
    {
      title: "交易数",
      dataIndex: "tradeCount",
      width: 90,
      align: "right",
      render: (n: number) => <span className="tabular-num">{n.toLocaleString("zh-CN")}</span>,
    },
    {
      title: "创建时间",
      dataIndex: "createdAt",
      width: 170,
      render: (s: string) => <span className="mono-cell">{formatLocalDateTime(s)}</span>,
    },
  ];

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">回测</h1>
          <p className="page-subtitle">配置策略与时间区间运行回测，追踪净值曲线与历史表现</p>
        </div>
        <div className="page-head-actions">
          <span className="date-chip">共 {total.toLocaleString("zh-CN")} 条记录</span>
          <Button icon={<ReloadOutlined />} onClick={() => void load(page)} loading={loading}>
            刷新
          </Button>
        </div>
      </div>

      <Card size="small" title="提交新回测">
        <BacktestTriggerForm />
      </Card>

      <Card size="small" title={`历史回测 (${total})`}>
        {error ? (
          <Alert
            type="error"
            showIcon
            message="回测列表加载失败"
            description={error}
            style={{ marginBottom: 12 }}
            action={
              <Button size="small" loading={loading} onClick={() => void load(page)}>
                重试
              </Button>
            }
          />
        ) : null}
        <Table
          rowKey="runId"
          dataSource={runs}
          columns={columns}
          loading={loading}
          pagination={{
            current: page,
            pageSize: PAGE_SIZE,
            total,
            showSizeChanger: false,
            showTotal: (count) => `共 ${count} 条`,
            onChange: (nextPage) => setPage(nextPage),
          }}
          size="small"
          scroll={{ x: 840 }}
          locale={{ emptyText: error ? "加载失败，请重试" : "还没有回测记录" }}
        />
      </Card>
    </div>
  );
}
