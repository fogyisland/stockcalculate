"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Alert, Button, Card, Space, Table, Tag, Tooltip, Typography } from "antd";
import { ArrowLeftOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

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
  error?: string;
}

interface FactorDetailResponse {
  code: string;
  date: string;
  count: number;
  factors: FactorRow[];
  error?: string;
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
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [loadingFactors, setLoadingFactors] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [factorsError, setFactorsError] = useState<string | null>(null);
  const historySeqRef = useRef(0);
  const factorsSeqRef = useRef(0);

  const loadHistory = useCallback(async (): Promise<string | undefined> => {
    const seq = ++historySeqRef.current;
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const r = await fetch(`/api/predictions/${encodeURIComponent(code)}?limit=90`, {
        cache: "no-store",
      });
      const d = (await r.json().catch(() => ({}))) as PredictionDetailResponse;
      if (seq !== historySeqRef.current) return undefined;
      if (!r.ok) {
        throw new Error(apiErrorMessage(d.error, httpStatusFallback(r.status, "加载历史预测")));
      }
      const list = Array.isArray(d.history) ? d.history : [];
      setHistory(list);
      return list[0]?.tradeDate;
    } catch (e) {
      if (seq !== historySeqRef.current) return undefined;
      console.error("load prediction history failed:", e);
      setHistoryError(e instanceof Error ? e.message : "加载历史预测失败");
      return undefined;
    } finally {
      if (seq === historySeqRef.current) setLoadingHistory(false);
    }
  }, [code]);

  const loadFactors = useCallback(async (tradeDate?: string) => {
    const seq = ++factorsSeqRef.current;
    setLoadingFactors(true);
    setFactorsError(null);
    try {
      const qs = tradeDate ? `?date=${encodeURIComponent(tradeDate)}` : "";
      const r = await fetch(`/api/predictions/factors/${encodeURIComponent(code)}${qs}`, {
        cache: "no-store",
      });
      const d = (await r.json().catch(() => ({}))) as FactorDetailResponse;
      if (seq !== factorsSeqRef.current) return;
      if (!r.ok) {
        throw new Error(apiErrorMessage(d.error, httpStatusFallback(r.status, "加载当日因子")));
      }
      setFactors(Array.isArray(d.factors) ? d.factors : []);
    } catch (e) {
      if (seq !== factorsSeqRef.current) return;
      console.error("load prediction factors failed:", e);
      setFactorsError(e instanceof Error ? e.message : "加载当日因子失败");
    } finally {
      if (seq === factorsSeqRef.current) setLoadingFactors(false);
    }
  }, [code]);

  useEffect(() => {
    setHistory([]);
    setFactors([]);
    const hSeq = historySeqRef;
    const fSeq = factorsSeqRef;
    void (async () => {
      const latestDate = await loadHistory();
      if (hSeq.current === fSeq.current || latestDate !== undefined) {
        void loadFactors(latestDate);
      } else {
        void loadFactors(undefined);
      }
    })();
    return () => {
      hSeq.current += 1;
      fSeq.current += 1;
    };
  }, [loadHistory, loadFactors]);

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
      title: (
        <Tooltip title="横截面 60 日滚动标准化分数：>0 高于近期均值，<0 低于近期均值">
          Z-score
        </Tooltip>
      ),
      dataIndex: "factorZscore",
      width: 100,
      render: (v: number | null) => (v != null ? v.toFixed(2) : "—"),
    },
  ];

  return (
    <Space direction="vertical" style={{ width: "100%" }} size="middle">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <Typography.Title level={3} style={{ margin: 0 }}>
          预测明细 — {code}
        </Typography.Title>
        <Link href="/predictions">
          <Button icon={<ArrowLeftOutlined />}>返回预测列表</Button>
        </Link>
      </div>

      {historyError ? (
        <Alert
          type="error"
          showIcon
          message="历史预测加载失败"
          description={historyError}
          action={
            <Button size="small" loading={loadingHistory} onClick={() => void loadHistory()}>
              重试
            </Button>
          }
        />
      ) : null}
      {factorsError ? (
        <Alert
          type="error"
          showIcon
          message="当日因子加载失败"
          description={factorsError}
          action={
            <Button size="small" loading={loadingFactors} onClick={() => void loadFactors(history[0]?.tradeDate)}>
              重试
            </Button>
          }
        />
      ) : null}

      <Card size="small" title={`历史预测 (近 90 个交易日, ${history.length})`}>
        <Table
          rowKey={(r) => r.tradeDate}
          dataSource={history}
          columns={historyColumns}
          loading={loadingHistory}
          pagination={false}
          size="small"
          scroll={{ x: 760 }}
          locale={{ emptyText: historyError ? "加载失败，请重试" : "暂无历史预测" }}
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
          scroll={{ x: 540 }}
          locale={{ emptyText: factorsError ? "加载失败，请重试" : "暂无当日因子" }}
        />
      </Card>
    </Space>
  );
}
