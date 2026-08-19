"use client";
import { useEffect, useState } from "react";
import { Spin, Alert, Button, Modal, message } from "antd";
import { useRouter } from "next/navigation";
import FactorCorrelationHeatmap from "@/components/(dashboard)/FactorCorrelationHeatmap";
import FactorAnalysisTriggerForm from "@/components/(dashboard)/FactorAnalysisTriggerForm";

export default function CorrelationMatrixPage() {
  const router = useRouter();
  const [matrix, setMatrix] = useState<Record<string, Record<string, number | null>> | null>(null);
  const [factorOrder, setFactorOrder] = useState<string[]>([]);
  const [selected, setSelected] = useState<{ x: string; y: string } | null>(null);

  const load = async () => {
    const r = await fetch("/api/admin/factors/runs?limit=1").then(r => r.json());
    const latest = r.runs?.[0];
    if (!latest?.runId) {
      setMatrix({});
      setFactorOrder([]);
      return;
    }
    const detail = await fetch(`/api/admin/factors/runs/${latest.runId}`).then(r => r.json());
    const parsed = detail.resultsJson ? JSON.parse(detail.resultsJson) : null;
    setMatrix(parsed?.correlation ?? {});
    setFactorOrder(parsed?.factors ?? []);
  };

  useEffect(() => { load().catch(e => message.error(`load failed: ${e}`)); }, []);

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子相关性矩阵</h2>
      <div style={{ marginBottom: 16 }}>
        <FactorAnalysisTriggerForm />
      </div>
      {matrix === null ? (
        <Spin />
      ) : factorOrder.length === 0 ? (
        <Alert
          type="info"
          showIcon
          message="尚无运行结果"
          description="触发一次因子分析后，相关性矩阵将在此展示。"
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
              open={true}
              title={`${selected.x} × ${selected.y}`}
              onCancel={() => setSelected(null)}
              footer={[
                <Button key="goto" type="primary" onClick={() => router.push(`/admin/factors/${selected.x}`)}>
                  查看 {selected.x} 详情
                </Button>,
                <Button key="close" onClick={() => setSelected(null)}>关闭</Button>,
              ]}
            >
              <p>Spearman 相关系数：{
                matrix[selected.x]?.[selected.y] === null || matrix[selected.x]?.[selected.y] === undefined
                  ? "—"
                  : (matrix[selected.x][selected.y] as number).toFixed(4)
              }</p>
              <p style={{ color: "#666" }}>v1 仅展示相关性数值；散点图需 zscore scatter API（Phase 7b）。</p>
            </Modal>
          )}
        </>
      )}
    </div>
  );
}