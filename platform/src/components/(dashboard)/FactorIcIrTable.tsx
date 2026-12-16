"use client";
import { Table } from "antd";
import type { FactorIcIrRow } from "@/lib/factor-analysis-types";

export default function FactorIcIrTable({
  rows,
  onRowClick,
}: {
  rows: FactorIcIrRow[];
  onRowClick?: (factorName: string) => void;
}) {
  const sorted = [...rows].sort((a, b) => Math.abs(b.icMean) - Math.abs(a.icMean));
  return (
    <Table
      dataSource={sorted}
      rowKey="factorName"
      pagination={{ pageSize: 20, showSizeChanger: false }}
      size="small"
      scroll={{ x: 640 }}
      columns={[
        {
          title: "Factor",
          dataIndex: "factorName",
          render: (name: string) =>
            onRowClick ? (
              <button
                type="button"
                className="link-button"
                onClick={() => onRowClick(name)}
              >
                {name}
              </button>
            ) : (
              name
            ),
        },
        {
          title: "IC mean",
          dataIndex: "icMean",
          sorter: (a, b) => a.icMean - b.icMean,
          render: (v: number) => (
            <span style={{ color: v >= 0 ? "#cf1322" : "#389e0d" }}>{v.toFixed(4)}</span>
          ),
        },
        { title: "IC std", dataIndex: "icStd", render: (v: number) => v.toFixed(4) },
        {
          title: "IR",
          dataIndex: "ir",
          sorter: (a, b) => a.ir - b.ir,
          render: (v: number) => (
            <span style={{ color: v >= 0 ? "#cf1322" : "#389e0d" }}>{v.toFixed(3)}</span>
          ),
        },
        { title: "nDays", dataIndex: "nDays", sorter: (a, b) => a.nDays - b.nDays },
      ]}
    />
  );
}
