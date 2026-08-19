"use client";
import { useEffect, useState } from "react";
import { Table, Tag, Modal, Button, Spin, message } from "antd";
import type { FactorAnalysisRunRow } from "@/lib/factor-analysis-types";

export default function FactorRunsPage() {
  const [runs, setRuns] = useState<FactorAnalysisRunRow[] | null>(null);
  const [detail, setDetail] = useState<string | null>(null);

  const load = async () => {
    const data = await fetch("/api/admin/factors/runs?limit=50").then(r => r.json());
    setRuns(data.runs ?? []);
  };

  useEffect(() => { load().catch(e => message.error(`load failed: ${e}`)); }, []);

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ marginTop: 0 }}>因子分析 运行历史</h2>
      {runs === null ? (
        <Spin />
      ) : (
        <Table
          dataSource={runs}
          rowKey="runId"
          pagination={{ pageSize: 20, showSizeChanger: false }}
          size="small"
          onRow={(record) => ({
            onClick: async () => {
              const d = await fetch(`/api/admin/factors/runs/${record.runId}`).then(r => r.json());
              const pretty = d.resultsJson ? JSON.stringify(JSON.parse(d.resultsJson), null, 2) : "(no results yet)";
              setDetail(pretty);
            },
            style: { cursor: "pointer" },
          })}
          columns={[
            { title: "runId", dataIndex: "runId", width: 220 },
            { title: "endDate", dataIndex: "endDate", width: 100 },
            { title: "lookback", dataIndex: "lookback", width: 80 },
            {
              title: "status", dataIndex: "status", width: 90,
              render: (s: string) => {
                const color = s === "done" ? "green" : s === "failed" ? "red" : "blue";
                return <Tag color={color}>{s}</Tag>;
              },
            },
            { title: "createdAt", dataIndex: "createdAt", width: 180,
              render: (d: string) => new Date(d).toLocaleString() },
            { title: "finishedAt", dataIndex: "finishedAt", width: 180,
              render: (d: string | null) => d ? new Date(d).toLocaleString() : "—" },
            {
              title: "error", dataIndex: "error", ellipsis: true,
              render: (e: string | null) => e ? e.slice(0, 80) : "—",
            },
          ]}
        />
      )}
      {detail !== null && (
        <Modal
          open={true}
          width={800}
          title="Run result JSON"
          onCancel={() => setDetail(null)}
          footer={<Button onClick={() => setDetail(null)}>关闭</Button>}
        >
          <pre style={{ maxHeight: 480, overflow: "auto", fontSize: 11 }}>
            {detail}
          </pre>
        </Modal>
      )}
    </div>
  );
}