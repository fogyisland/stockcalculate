"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function FactorCoverageChart({
  coverage,
  factorOrder,
}: {
  coverage: Record<string, { avgPct: number; minPct: number; maxPct: number; daysObserved: number }>;
  factorOrder: string[];
}) {
  const option = useMemo(() => ({
    tooltip: { trigger: "axis" },
    grid: { left: 120, right: 20, top: 20, bottom: 40 },
    xAxis: { type: "value", name: "% populated", min: 0, max: 1 },
    yAxis: { type: "category", data: factorOrder, axisLabel: { fontSize: 10 } },
    series: [{
      type: "bar",
      data: factorOrder.map(fn => coverage[fn]?.avgPct ?? 0),
      itemStyle: { color: "#1677ff" },
    }],
  }), [coverage, factorOrder]);
  return <ReactECharts option={option} style={{ height: `${Math.max(400, factorOrder.length * 18)}px`, width: "100%" }} />;
}