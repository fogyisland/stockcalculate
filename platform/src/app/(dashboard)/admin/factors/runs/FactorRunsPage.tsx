"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Modal, Skeleton, Table, Tag } from "antd";
import type { FactorAnalysisRunRow } from "@/lib/factor-analysis-types";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

interface RunsResponse {
  runs?: FactorAnalysisRunRow[];
  error?: string;
}

interface RunDetailResponse {
  resultsJson?: string | null;
  error?: string;
}

async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("factor runs API returned non-JSON response:", err);
    return {} as T;
  }
}

function prettyPrintResults(raw: string): string {
  const parsed: unknown = JSON.parse(raw);
  return JSON.stringify(parsed, null, 2);
}

export default function FactorRunsPage() {
  const { message } = App.useApp();
  const [runs, setRuns] = useState<FactorAnalysisRunRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState<string | null>(null);
  const loadSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const res = await fetch("/api/admin/factors/runs?limit=50", { cache: "no-store" });
      const data = await readJson<RunsResponse>(res);
      if (seq !== loadSeqRef.current) return;
      if (!res.ok) {
        throw new Error(apiErrorMessage(data.error, httpStatusFallback(res.status, "加载运行历史")));
      }
      setRuns(Array.isArray(data.runs) ? data.runs : []);
      setError(null);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      console.error("load factor runs failed:", err);
      const detailText = err instanceof Error ? err.message : "加载运行历史失败";
      setError(detailText);
      message.error(detailText);
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    void load();
    return () => {
      loadSeqRef.current += 1;
      detailSeqRef.current += 1;
    };
  }, [load]);

  const openDetail = useCallback(
    async (runId: string) => {
      const seq = ++detailSeqRef.current;
      setDetailLoading(runId);
      try {
        const res = await fetch(`/api/admin/factors/runs/${encodeURIComponent(runId)}`, {
          cache: "no-store",
        });
        const data = await readJson<RunDetailResponse>(res);
        if (seq !== detailSeqRef.current) return;
        if (!res.ok) {
          throw new Error(apiErrorMessage(data.error, httpStatusFallback(res.status, "加载运行结果")));
        }
        if (!data.resultsJson) {
          setDetail("(no results yet)");
          return;
        }
        try {
          setDetail(prettyPrintResults(data.resultsJson));
        } catch (parseErr) {
          console.error("parse factor run results failed:", parseErr);
          throw new Error("运行结果不是合法 JSON，无法解析");
        }
      } catch (err) {
        if (seq !== detailSeqRef.current) return;
        console.error("load factor run detail failed:", err);
        message.error(err instanceof Error ? err.message : "加载运行结果失败");
      } finally {
        if (seq === detailSeqRef.current) setDetailLoading(null);
      }
    },
    [message],
  );

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子分析 运行历史</h2>
      {error ? (
        <Alert
          type="error"
          showIcon
          message="运行历史加载失败"
          description={error}
          style={{ marginBottom: 16 }}
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}
      {runs === null ? (
        error ? null : <Skeleton active paragraph={{ rows: 4 }} />
      ) : (
        <Table
          dataSource={runs}
          rowKey="runId"
          loading={loading}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          size="small"
          scroll={{ x: 980 }}
          locale={{ emptyText: error ? "加载失败，请重试" : "暂无运行记录" }}
          onRow={(record) => ({
            onClick: () => void openDetail(record.runId),
            style: { cursor: "pointer" },
          })}
          columns={[
            {
              title: "runId",
              dataIndex: "runId",
              width: 220,
              render: (runId: string) => (
                <button
                  type="button"
                  className="link-button"
                  disabled={detailLoading !== null}
                  onClick={(event) => {
                    event.stopPropagation();
                    void openDetail(runId);
                  }}
                >
                  {detailLoading === runId ? "加载中…" : runId}
                </button>
              ),
            },
            { title: "endDate", dataIndex: "endDate", width: 100 },
            { title: "lookback", dataIndex: "lookback", width: 80 },
            {
              title: "status",
              dataIndex: "status",
              width: 90,
              render: (s: string) => {
                const color = s === "done" ? "green" : s === "failed" ? "red" : "blue";
                return <Tag color={color}>{s}</Tag>;
              },
            },
            {
              title: "createdAt",
              dataIndex: "createdAt",
              width: 180,
              render: (d: string) => new Date(d).toLocaleString("zh-CN"),
            },
            {
              title: "finishedAt",
              dataIndex: "finishedAt",
              width: 180,
              render: (d: string | null) => (d ? new Date(d).toLocaleString("zh-CN") : "—"),
            },
            {
              title: "error",
              dataIndex: "error",
              ellipsis: true,
              render: (e: string | null) =>
                e ? (
                  <span title={e} tabIndex={0}>
                    {e.length > 80 ? `${e.slice(0, 80)}…` : e}
                  </span>
                ) : (
                  "—"
                ),
            },
          ]}
        />
      )}
      {detail !== null && (
        <Modal
          open
          width={800}
          title="Run result JSON"
          onCancel={() => setDetail(null)}
          footer={<Button onClick={() => setDetail(null)}>关闭</Button>}
        >
          <pre style={{ maxHeight: 480, overflow: "auto", fontSize: 11 }}>{detail}</pre>
        </Modal>
      )}
    </div>
  );
}
