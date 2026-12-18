"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Space, Table, Tabs, Tag } from "antd";
import { ReloadOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import { REPORT_TYPES, REPORT_TYPE_LABEL } from "@/lib/report-types";
import type { ReportType } from "@/types/reports";
import { formatDateTime } from "@/lib/datetime-format";
import { apiErrorMessage, httpStatusFallback } from "@/lib/ui-errors";

const PAGE_SIZE = 20;

interface ReportRow {
  id: number;
  type: ReportType;
  status: string;
  artifactSize: number | null;
  artifactMime: string | null;
  finishedAt: string | null;
  createdAt: string;
}

interface ReportsResponse {
  reports?: ReportRow[];
  total?: number;
  error?: string;
}

export function ReportsBrowsePage() {
  const [tab, setTab] = useState<string>("all");
  const [rows, setRows] = useState<ReportRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const load = useCallback(
    async (activeTab: string, activePage: number) => {
      const seq = ++requestSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({
          limit: String(PAGE_SIZE),
          page: String(activePage),
        });
        if (activeTab !== "all") params.set("type", activeTab);
        const res = await fetch(`/api/reports?${params.toString()}`, { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as ReportsResponse;
        if (seq !== requestSeqRef.current) return;
        if (!res.ok) {
          throw new Error(apiErrorMessage(data.error, httpStatusFallback(res.status, "加载报告")));
        }
        setRows(Array.isArray(data.reports) ? data.reports : []);
        setTotal(typeof data.total === "number" ? data.total : 0);
      } catch (err) {
        if (seq !== requestSeqRef.current) return;
        console.error("failed to load reports:", err);
        setError(err instanceof Error ? err.message : "加载报告失败");
      } finally {
        if (seq === requestSeqRef.current) setLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    void load(tab, page);
    return () => {
      requestSeqRef.current += 1;
    };
  }, [tab, page, load]);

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
      render: (t) => formatDateTime(t),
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
    <div className="page-stack">
      <div className="page-head">
        <div>
          <h1 className="page-title">报告中心</h1>
          <p className="page-subtitle">浏览并下载已生成的 PDF、CSV 与 XLSX 研究报告产物</p>
        </div>
        <div className="page-head-actions">
          <span className="date-chip">共 {total.toLocaleString("zh-CN")} 份</span>
          <Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load(tab, page)}>
            刷新
          </Button>
        </div>
      </div>

      <Card size="small">
      <Tabs
        activeKey={tab}
        onChange={(key) => {
          setTab(key);
          setPage(1);
        }}
        items={[
          { key: "all", label: "全部" },
          ...REPORT_TYPES.map((t) => ({ key: t, label: REPORT_TYPE_LABEL[t] })),
        ]}
      />
      {error ? (
        <Space style={{ marginBottom: 12 }}>
          <Alert
            type="error"
            showIcon
            message="报告列表加载失败"
            description={error}
            action={
              <Button size="small" loading={loading} onClick={() => void load(tab, page)}>
                重试
              </Button>
            }
          />
        </Space>
      ) : null}
      <Table
        rowKey="id"
        dataSource={rows}
        columns={columns}
        loading={loading}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total,
          showSizeChanger: false,
          showTotal: (count) => `共 ${count} 份`,
          onChange: (nextPage) => setPage(nextPage),
        }}
        scroll={{ x: 720 }}
        locale={{ emptyText: error ? "加载失败，请重试" : "暂无已完成的报告" }}
      />
      </Card>
    </div>
  );
}
