"use client";
import { useMemo } from "react";
import { ResponsiveChart } from "@/components/ResponsiveChart";

export default function FactorCoverageChart({
  coverage,
  factorOrder,
}: {
  coverage: Record<string, { avgPct: number; minPct: number; maxPct: number; daysObserved: number }>;
  factorOrder: string[];
}) {
  const option = useMemo(() => {
    const vals = factorOrder.map((fn) => {
      const raw = coverage[fn]?.avgPct ?? 0;
      return raw <= 1 ? raw * 100 : raw;
    });
    return {
      tooltip: { trigger: "axis" },
      grid: { left: 140, right: 24, top: 20, bottom: 40 },
      xAxis: { type: "value", name: "覆盖率 (%)", min: 0, max: 100 },
      yAxis: { type: "category", data: factorOrder, axisLabel: { fontSize: 10 } },
      series: [{
        type: "bar",
        data: vals,
        itemStyle: { color: "#146b55" },
      }],
    };
  }, [coverage, factorOrder]);
  return <ResponsiveChart option={option} style={{ height: `${Math.max(400, factorOrder.length * 18)}px`, width: "100%" }} />;
}