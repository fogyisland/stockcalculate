"use client";
import { Table, Tooltip } from "antd";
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
          title: "因子名称",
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
          title: (
            <Tooltip title="信息系数均值（Rank IC），衡量因子值与未来收益的相关性">
              IC 均值
            </Tooltip>
          ),
          dataIndex: "icMean",
          sorter: (a, b) => a.icMean - b.icMean,
          render: (v: number) => (
            <span style={{ color: v > 0 ? "var(--up)" : v < 0 ? "var(--down)" : undefined }}>{v.toFixed(4)}</span>
          ),
        },
        {
          title: (
            <Tooltip title="信息系数标准差，衡量因子预测能力的稳定性">
              IC 标准差
            </Tooltip>
          ),
          dataIndex: "icStd",
          render: (v: number) => v.toFixed(4),
        },
        {
          title: (
            <Tooltip title="信息比率（IC 均值 / IC 标准差），绝对值越大选股稳定性越强">
              IR 比率
            </Tooltip>
          ),
          dataIndex: "ir",
          sorter: (a, b) => a.ir - b.ir,
          render: (v: number) => (
            <span style={{ color: v > 0 ? "var(--up)" : v < 0 ? "var(--down)" : undefined }}>{v.toFixed(3)}</span>
          ),
        },
        { title: "有效天数", dataIndex: "nDays", sorter: (a, b) => a.nDays - b.nDays },
      ]}
    />
  );
}
