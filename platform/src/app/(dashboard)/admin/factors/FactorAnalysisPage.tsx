"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, App, Button, Skeleton, Tabs } from "antd";
import { useRouter } from "next/navigation";
import FactorAnalysisTriggerForm from "@/components/(dashboard)/FactorAnalysisTriggerForm";
import FactorCatalogTable from "@/components/(dashboard)/FactorCatalogTable";
import FactorIcIrTable from "@/components/(dashboard)/FactorIcIrTable";
import type { FactorCatalogRow, FactorIcIrRow } from "@/lib/factor-analysis-types";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

interface CatalogResponse {
  rows?: FactorCatalogRow[];
  error?: string;
}

interface RunsResponse {
  runs?: Array<{ runId?: string }>;
  error?: string;
}

interface RunDetailResponse {
  icIr?: FactorIcIrRow[];
  error?: string;
}

async function readJson<T>(res: Response): Promise<T> {
  try {
    return (await res.json()) as T;
  } catch (err) {
    console.warn("factor analysis API returned non-JSON response:", err);
    return {} as T;
  }
}

export default function FactorAnalysisPage() {
  const router = useRouter();
  const { message } = App.useApp();
  const [catalog, setCatalog] = useState<FactorCatalogRow[] | null>(null);
  const [icir, setIcir] = useState<FactorIcIrRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    try {
      const catalogRes = await fetch("/api/admin/factors/catalog", { cache: "no-store" });
      const catalogPayload = await readJson<CatalogResponse>(catalogRes);
      if (!catalogRes.ok) {
        throw new Error(
          apiErrorMessage(catalogPayload.error, httpStatusFallback(catalogRes.status, "加载因子目录")),
        );
      }
      const catalogRows = Array.isArray(catalogPayload.rows) ? catalogPayload.rows : [];

      const runsRes = await fetch("/api/admin/factors/runs?limit=1", { cache: "no-store" });
      const runsPayload = await readJson<RunsResponse>(runsRes);
      if (!runsRes.ok) {
        throw new Error(
          apiErrorMessage(runsPayload.error, httpStatusFallback(runsRes.status, "加载运行历史")),
        );
      }
      const latest = runsPayload.runs?.[0];
      let icirRows: FactorIcIrRow[] = [];
      if (latest?.runId) {
        const detailRes = await fetch(
          `/api/admin/factors/runs/${encodeURIComponent(latest.runId)}`,
          { cache: "no-store" },
        );
        const detail = await readJson<RunDetailResponse>(detailRes);
        if (!detailRes.ok) {
          throw new Error(
            apiErrorMessage(detail.error, httpStatusFallback(detailRes.status, "加载 IC/IR 结果")),
          );
        }
        icirRows = Array.isArray(detail.icIr) ? detail.icIr : [];
      }
      if (seq !== requestSeqRef.current) return;
      setCatalog(catalogRows);
      setIcir(icirRows);
      setError(null);
    } catch (err) {
      if (seq !== requestSeqRef.current) return;
      console.error("load factor analysis failed:", err);
      const detail = err instanceof Error ? err.message : "加载因子分析失败";
      setError(detail);
      message.error(detail);
    } finally {
      if (seq === requestSeqRef.current) {
        setLoading(false);
      }
    }
  }, [message]);

  useEffect(() => {
    void load();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [load]);

  const isLoading = catalog === null || icir === null;

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">因子分析</h1>
          <p className="page-subtitle">因子目录、IC/IR 排名与触发分析计算</p>
        </div>
      </div>
      <div>
        <FactorAnalysisTriggerForm onTriggered={() => void load()} />
      </div>
      {error ? (
        <Alert
          type="error"
          showIcon
          message="因子分析数据加载失败"
          description={error}
          style={{ marginBottom: 16 }}
          action={
            <Button size="small" loading={loading} onClick={() => void load()}>
              重试
            </Button>
          }
        />
      ) : null}
      {error && isLoading ? null : (
        <Tabs
          items={[
            {
              key: "catalog",
              label: "因子目录",
              children: isLoading ? (
                <Skeleton active paragraph={{ rows: 4 }} />
              ) : (
                <FactorCatalogTable rows={catalog ?? []} />
              ),
            },
            {
              key: "icir",
              label: "IC/IR 排名",
              children: isLoading ? (
                <Skeleton active paragraph={{ rows: 4 }} />
              ) : (
                <FactorIcIrTable
                  rows={icir ?? []}
                  onRowClick={(fn) => router.push(`/admin/factors/${encodeURIComponent(fn)}`)}
                />
              ),
            },
          ]}
        />
      )}
    </div>
  );
}
