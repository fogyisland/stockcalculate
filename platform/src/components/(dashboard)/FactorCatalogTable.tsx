"use client";
import { Table, Tag, Tooltip } from "antd";
import type { FactorCatalogRow } from "@/lib/factor-analysis-types";

export default function FactorCatalogTable({ rows }: { rows: FactorCatalogRow[] }) {
  return (
    <Table
      dataSource={rows}
      rowKey="factorName"
      pagination={{ pageSize: 20, showSizeChanger: false }}
      size="small"
      scroll={{ x: 760 }}
      columns={[
        { title: "Factor", dataIndex: "factorName", sorter: (a, b) => a.factorName.localeCompare(b.factorName) },
        { title: "Dimension", dataIndex: "dimension", filters: Array.from(new Set(rows.map(r => r.dimension))).map(d => ({ text: d, value: d })), onFilter: (v, r) => r.dimension === v },
        {
          title: "Formula",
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
        { title: "Source", dataIndex: "source" },
        { title: "Enabled", dataIndex: "enabled", render: (e: number) => e === 1 ? <Tag color="green">enabled</Tag> : <Tag>disabled</Tag> },
        { title: "Created", dataIndex: "createdAt", render: (d: string) => new Date(d).toLocaleDateString() },
      ]}
    />
  );
}