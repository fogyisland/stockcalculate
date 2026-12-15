"use client";
import { useEffect, useState } from "react";
import { Card, Table, Tabs, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { REPORT_TYPES, REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";

interface ReportRow {
  id: number;
  type: ReportType;
  status: string;
  artifactSize: number | null;
  artifactMime: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export function ReportsBrowsePage() {
  const [tab, setTab] = useState<string>("all");
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function fetchReports() {
      setLoading(true);
      try {
        const url = tab === "all"
          ? "/api/reports?limit=100"
          : `/api/reports?type=${tab}&limit=100`;
        const res = await fetch(url);
        const data = await res.json();
        if (!cancelled) setRows(data.reports ?? []);
      } catch (err) {
        console.error("failed to load reports:", err);
        if (!cancelled) setRows([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void fetchReports();
    return () => { cancelled = true; };
  }, [tab]);

  const columns: ColumnsType<ReportRow> = [
    { title: "ID", dataIndex: "id", width: 60 },
    {
      title: "类型",
      dataIndex: "type",
      render: (t: ReportType) => <Tag color="blue">{REPORT_TYPE_LABEL[t] ?? t}</Tag>,
    },
    {
      title: "大小",
      dataIndex: "artifactSize",
      render: (s) => (s ? `${(s / 1024).toFixed(1)} KB` : "—"),
    },
    {
      title: "完成时间",
      dataIndex: "finishedAt",
      render: (t) => (t ? new Date(t).toLocaleString("zh-CN") : "—"),
    },
    {
      title: "下载",
      render: (_, row) => {
        if (!row.artifactSize) return "—";
        const isCsv = row.artifactMime?.includes("csv");
        const isXlsx = row.artifactMime?.includes("spreadsheetml");
        const isPdf = row.artifactMime?.includes("pdf");
        return (
          <div style={{ display: "flex", gap: 8 }}>
            <a href={`/api/reports/${row.id}/download`} target="_blank" rel="noopener">
              {isPdf ? "下载 PDF" : isXlsx ? "下载 XLSX" : isCsv ? "下载 CSV" : "下载"}
            </a>
            {isCsv && row.type === "screener_result" && (
              <a href={`/api/reports/${row.id}/download?format=xlsx`} target="_blank" rel="noopener">
                下载 XLSX
              </a>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <Card title={<Typography.Title level={4} style={{ margin: 0 }}>报告中心</Typography.Title>}>
      <Tabs
        activeKey={tab}
        onChange={setTab}
        items={[
          { key: "all", label: "全部" },
          ...REPORT_TYPES.map(t => ({ key: t, label: REPORT_TYPE_LABEL[t] })),
        ]}
      />
      <Table rowKey="id" dataSource={rows} columns={columns} loading={loading} pagination={{ pageSize: 20 }} />
    </Card>
  );
}