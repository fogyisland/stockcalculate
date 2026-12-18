"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Modal, Skeleton } from "antd";
import { useRouter } from "next/navigation";
import FactorCorrelationHeatmap from "@/components/(dashboard)/FactorCorrelationHeatmap";
import FactorAnalysisTriggerForm from "@/components/(dashboard)/FactorAnalysisTriggerForm";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

interface RunsResponse {
  runs?: Array<{ runId?: string; status?: string }>;
  error?: string;
}

interface RunDetailResponse {
  resultsJson?: string | null;
  error?: string;
}

interface ParsedResults {
  correlation?: Record<string, Record<string, number | null>>;
  factors?: string[];
}

async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("factor API returned non-JSON response:", err);
    return {} as T;
  }
}

function parseResults(raw: string): ParsedResults {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("运行结果格式不正确");
  }
  const record = parsed as Record<string, unknown>;
  const correlation =
    record.correlation && typeof record.correlation === "object" && !Array.isArray(record.correlation)
      ? (record.correlation as Record<string, Record<string, number | null>>)
      : {};
  const factors = Array.isArray(record.factors)
    ? record.factors.filter((item): item is string => typeof item === "string")
    : [];
  return { correlation, factors };
}

export default function CorrelationMatrixPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const [matrix, setMatrix] = useState<Record<string, Record<string, number | null>> | null>(null);
  const [factorOrder, setFactorOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [latestPending, setLatestPending] = useState(false);
  const [selected, setSelected] = useState<{ x: string; y: string } | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const runsRes = await fetch("/api/admin/factors/runs?limit=1", { cache: "no-store" });
      const runsPayload = await readJson<RunsResponse>(runsRes);
      if (!runsRes.ok) {
        throw new Error(apiErrorMessage(runsPayload.error, httpStatusFallback(runsRes.status, "加载运行列表")));
      }
      const latest = runsPayload.runs?.[0];
      if (seq !== requestSeqRef.current) return;
      if (!latest?.runId) {
        setMatrix({});
        setFactorOrder([]);
        setLatestPending(false);
        setError(null);
        return;
      }
      const detailRes = await fetch(`/api/admin/factors/runs/${encodeURIComponent(latest.runId)}`, {
        cache: "no-store",
      });
      const detail = await readJson<RunDetailResponse>(detailRes);
      if (!detailRes.ok) {
        throw new Error(apiErrorMessage(detail.error, httpStatusFallback(detailRes.status, "加载运行详情")));
      }
      if (seq !== requestSeqRef.current) return;
      if (!detail.resultsJson) {
        setMatrix({});
        setFactorOrder([]);
        setLatestPending(true);
        setError(null);
        return;
      }
      let parsed: ParsedResults;
      try {
        parsed = parseResults(detail.resultsJson);
      } catch (parseErr) {
        console.error("parse factor run results failed:", parseErr);
        throw new Error("运行结果解析失败，请重新运行因子分析");
      }
      setMatrix(parsed.correlation ?? {});
      setFactorOrder(parsed.factors ?? []);
      setLatestPending(false);
      setError(null);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      console.error("load factor correlation matrix failed:", err);
      setError(err instanceof Error ? err.message : "加载相关性矩阵失败");
      if (err instanceof Error) message.error(err.message);
    } finally {
      if (seq === requestSeqRef.current) setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load]);

  const selectedValue =
    selected && matrix ? matrix[selected.x]?.[selected.y] : null;

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">因子相关性矩阵</h1>
          <p className="page-subtitle">检验因子间 Spearman 相关性，点击热力图单元格可下钻查看单因子详情</p>
        </div>
      </div>
      <div>
        <FactorAnalysisTriggerForm onTriggered={() => void load()} />
      </div>
      {loading && matrix === null ? (
        <Skeleton active paragraph={{ rows: 6 }} />
      ) : error ? (
        <Alert
          type="error"
          showIcon
          message="相关性矩阵加载失败"
          description={error}
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : matrix === null ? (
        <Alert
          type="info"
          showIcon
          message="尚无运行结果"
          description="触发一次因子分析后，相关性矩阵将在此展示。"
        />
      ) : factorOrder.length === 0 ? (
        <Alert
          type="info"
          showIcon
          message={latestPending ? "最近一次运行尚未产出结果" : "尚无运行结果"}
          description={
            latestPending
              ? "运行完成后点击刷新即可查看相关性矩阵。"
              : "触发一次因子分析后，相关性矩阵将在此展示。"
          }
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              刷新
            </Button>
          }
        />
      ) : (
        <>
          <FactorCorrelationHeatmap
            matrix={matrix}
            factorOrder={factorOrder}
            onCellClick={(x, y) => setSelected({ x, y })}
          />
          {selected && (
            <Modal
              open
              title={`${selected.x} × ${selected.y}`}
              onCancel={() => setSelected(null)}
              footer={[
                <Button
                  key="goto"
                  type="primary"
                  onClick={() => {
                    const target = selected.x;
                    setSelected(null);
                    router.push(`/admin/factors/${encodeURIComponent(target)}`);
                  }}
                >
                  查看 {selected.x} 详情
                </Button>,
                <Button key="close" onClick={() => setSelected(null)}>
                  关闭
                </Button>,
              ]}
            >
              <p>
                Spearman 相关系数：
                {selectedValue === null || selectedValue === undefined
                  ? "—"
                  : selectedValue.toFixed(4)}
              </p>
              <p style={{ color: "var(--muted)" }}>
                v1 仅展示相关性数值；散点图需 zscore scatter API（Phase 7b）。
              </p>
            </Modal>
          )}
        </>
      )}
    </div>
  );
}
