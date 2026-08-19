"use client";
import { useEffect, useState } from "react";
import { Tabs, Spin, message } from "antd";
import { useRouter } from "next/navigation";
import FactorAnalysisTriggerForm from "@/components/(dashboard)/FactorAnalysisTriggerForm";
import FactorCatalogTable from "@/components/(dashboard)/FactorCatalogTable";
import FactorIcIrTable from "@/components/(dashboard)/FactorIcIrTable";
import type { FactorCatalogRow, FactorIcIrRow } from "@/lib/factor-analysis-types";

export default function FactorAnalysisPage() {
  const router = useRouter();
  const [catalog, setCatalog] = useState<FactorCatalogRow[] | null>(null);
  const [icir, setIcir] = useState<FactorIcIrRow[] | null>(null);

  const load = async () => {
    // Fetch catalog directly via Prisma (server-rendered alternative
    // would be `/api/admin/factors/catalog` — but catalog rarely
    // changes, and a client fetch keeps the page simple).
    const c = await fetch("/api/admin/factors/catalog").then(r => r.json());
    setCatalog(c.rows ?? []);
    // IC/IR comes from the latest done run (or empty)
    const r = await fetch("/api/admin/factors/runs?limit=1").then(r => r.json());
    const latest = r.runs?.[0];
    if (latest?.runId) {
      const detail = await fetch(`/api/admin/factors/runs/${latest.runId}`).then(r => r.json());
      setIcir(detail.icIr ?? []);
    } else {
      setIcir([]);
    }
  };

  useEffect(() => { load().catch(e => message.error(`load failed: ${e}`)); }, []);

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子分析</h2>
      <div style={{ marginBottom: 16 }}>
        <FactorAnalysisTriggerForm />
      </div>
      <Tabs
        items={[
          {
            key: "catalog",
            label: "Catalog",
            children: catalog === null ? <Spin /> : (
              <FactorCatalogTable rows={catalog} />
            ),
          },
          {
            key: "icir",
            label: "IC/IR Ranking",
            children: icir === null ? <Spin /> : (
              <FactorIcIrTable
                rows={icir}
                onRowClick={(fn) => router.push(`/admin/factors/${fn}`)}
              />
            ),
          },
        ]}
      />
    </div>
  );
}
