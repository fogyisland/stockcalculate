"use client";
import { Table, Tag, Tooltip } from "antd";
import { formatDate } from "@/lib/datetime-format";
import type { FactorCatalogRow } from "@/lib/factor-analysis-types";

const DIMENSION_LABELS: Record<string, string> = {
  technical: "技术面",
  capital: "资金面",
  sentiment: "情绪面",
  external: "外部关联",
  a_share_specific: "A股特色",
};

export default function FactorCatalogTable({ rows }: { rows: FactorCatalogRow[] }) {
  return (
    <Table
      dataSource={rows}
      rowKey="factorName"
      pagination={{ pageSize: 20, showSizeChanger: false }}
      size="small"
      scroll={{ x: 760 }}
      columns={[
        { title: "因子名称", dataIndex: "factorName", sorter: (a, b) => a.factorName.localeCompare(b.factorName) },
        {
          title: "维度",
          dataIndex: "dimension",
          render: (d: string) => DIMENSION_LABELS[d] ?? d,
          filters: Array.from(new Set(rows.map(r => r.dimension))).map(d => ({
            text: DIMENSION_LABELS[d] ?? d,
            value: d,
          })),
          onFilter: (v, r) => r.dimension === v,
        },
        {
          title: "计算公式",
          dataIndex: "formula",
          render: (f: string | null) =>
            f ? (
              <Tooltip title={f}>
                <span tabIndex={0}>{f.length > 40 ? `${f.slice(0, 40)}…` : f}</span>
              </Tooltip>
            ) : (
              "—"
            ),
        },
        { title: "数据源", dataIndex: "source" },
        {
          title: "状态",
          dataIndex: "enabled",
          render: (e: number) => (e === 1 ? <Tag color="green">已启用</Tag> : <Tag>已停用</Tag>),
        },
        { title: "创建时间", dataIndex: "createdAt", render: (d: string) => formatDate(d) },
      ]}
    />
  );
}