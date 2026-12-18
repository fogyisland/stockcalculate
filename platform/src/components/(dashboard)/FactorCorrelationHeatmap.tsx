"use client";
import { useMemo } from "react";
import { ResponsiveChart } from "@/components/ResponsiveChart";

export default function FactorCorrelationHeatmap({
  matrix,
  factorOrder,
  onCellClick,
}: {
  matrix: Record<string, Record<string, number | null>>;
  factorOrder: string[];
  onCellClick?: (x: string, y: string) => void;
}) {
  const option = useMemo(() => {
    const data: [number, number, number | null][] = [];
    factorOrder.forEach((x, i) => {
      factorOrder.forEach((y, j) => {
        const v = matrix[x]?.[y];
        data.push([i, j, v]);
      });
    });
    return {
      tooltip: {
        formatter: (p: { value: [number, number, number | null] }) => {
          const [i, j, v] = p.value;
          return `${factorOrder[i]} × ${factorOrder[j]}: ${v === null ? "—" : v.toFixed(3)}`;
        },
      },
      grid: { left: 130, right: 16, top: 16, bottom: 120, containLabel: false },
      xAxis: { type: "category", data: factorOrder, axisLabel: { rotate: 90, fontSize: 10 } },
      yAxis: { type: "category", data: factorOrder, axisLabel: { fontSize: 10 } },
      visualMap: { min: -1, max: 1, calculable: true, orient: "horizontal", left: "center", bottom: 0,
        inRange: { color: ["#16805b", "#ffffff", "#c7382c"] } },
      series: [{
        type: "heatmap", data,
        label: { show: false },
        emphasis: { itemStyle: { shadowBlur: 10, shadowColor: "rgba(0, 0, 0, 0.5)" } },
      }],
    };
  }, [matrix, factorOrder]);

  return (
    <ResponsiveChart
      option={option}
      style={{ height: "640px", width: "100%" }}
      onEvents={{
        click: (e: { value: [number, number, number | null] }) => {
          const [i, j] = e.value;
          onCellClick?.(factorOrder[i], factorOrder[j]);
        },
      }}
    />
  );
}