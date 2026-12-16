"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Input, Space, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import Link from "next/link";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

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
  error?: string;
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

function normalizeLimit(raw: string): number {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return 50;
  return Math.min(200, Math.max(1, Math.round(parsed)));
}

export function PredictionsPage() {
  const [rows, setRows] = useState<PredictionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [limit, setLimit] = useState<string>("50");
  const [error, setError] = useState<string | null>(null);
  const [tradeDate, setTradeDate] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async (lim: number) => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      // No `date` param — the API serves the newest trade date that has
      // predictions (the predict cron runs after the close, so "today" is
      // often not populated yet). A date picker would hit the same route
      // with `?date=YYYYMMDD`.
      const r = await fetch(`/api/predictions?limit=${lim}`, { cache: "no-store" });
      const d = (await r.json().catch(() => ({}))) as PredictResponse;
      if (seq !== requestSeqRef.current) return;
      if (!r.ok) {
        throw new Error(apiErrorMessage(d.error, httpStatusFallback(r.status, "加载预测结果")));
      }
      setRows(Array.isArray(d.predictions) ? d.predictions : []);
      setTradeDate(typeof d.date === "string" && d.date ? d.date : null);
    } catch (e) {
      if (seq !== requestSeqRef.current) return;
      console.error("load predictions failed:", e);
      setError(e instanceof Error ? e.message : "加载预测结果失败");
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, []);

  // 输入防抖，避免每次按键都发起请求。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load(normalizeLimit(limit));
    }, 400);
    return () => {
      window.clearTimeout(timer);
      requestSeqRef.current += 1;
    };
  }, [limit, load]);

  const columns: ColumnsType<PredictionRow> = [
    {
      title: "代码",
      dataIndex: "code",
      width: 100,
      render: (code: string) => <Link href={`/predictions/${encodeURIComponent(code)}`}>{code}</Link>,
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
      <Space style={{ justifyContent: "space-between", width: "100%" }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>
          预测结果
        </Typography.Title>
        <Space>
          {tradeDate ? <Tag color="blue">交易日 {tradeDate}</Tag> : null}
          <Input
            type="number"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
            onBlur={() => setLimit(String(normalizeLimit(limit)))}
            style={{ width: 110 }}
            min={1}
            max={200}
            placeholder="条数 1-200"
            aria-label="显示条数"
          />
          <Button
            loading={loading}
            onClick={() => {
              const normalized = normalizeLimit(limit);
              setLimit(String(normalized));
              void load(normalized);
            }}
          >
            刷新
          </Button>
        </Space>
      </Space>

      {error ? (
        <Alert
          type="error"
          showIcon
          message="预测结果加载失败"
          description={error}
          action={
            <Button size="small" loading={loading} onClick={() => void load(normalizeLimit(limit))}>
              重试
            </Button>
          }
        />
      ) : null}

      <Card
        size="small"
        title={rows.length > 0 ? `按强势概率排序 (${rows.length})` : "按强势概率排序"}
      >
        <Table
          rowKey={(r) => `${r.tradeDate}-${r.code}`}
          dataSource={rows}
          columns={columns}
          loading={loading}
          pagination={false}
          size="small"
          scroll={{ x: 780 }}
          locale={{
            emptyText: error ? (
              "加载失败，请重试"
            ) : (
              <span>
                暂无预测数据。预测在每日收盘后由流水线生成；可点击「刷新」拉取最新结果，
                或前往
                <Link href="/admin/predictions/operations">触发操作</Link>
                手动重跑训练。
              </span>
            ),
          }}
        />
      </Card>
    </Space>
  );
}
