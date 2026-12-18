"use client";
import { useMemo } from "react";
import { ResponsiveChart } from "@/components/ResponsiveChart";

export default function FactorIcSeriesChart({
  series,
}: {
  series: { date: string; ic: number | null }[];
}) {
  const option = useMemo(() => ({
    tooltip: { trigger: "axis" },
    grid: { left: 50, right: 20, top: 20, bottom: 40 },
    xAxis: { type: "category", data: series.map(s => s.date), axisLabel: { rotate: 45, fontSize: 10 } },
    yAxis: { type: "value", min: -1, max: 1, name: "IC" },
    series: [{
      type: "line",
      data: series.map(s => s.ic),
      symbol: "none",
      lineStyle: { width: 1, color: "#146b55" },
      areaStyle: { opacity: 0.1, color: "#146b55" },
    }],
  }), [series]);
  return <ResponsiveChart option={option} style={{ height: "300px", width: "100%" }} />;
}