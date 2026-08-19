"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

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
      lineStyle: { width: 1 },
      areaStyle: { opacity: 0.1 },
    }],
  }), [series]);
  return <ReactECharts option={option} style={{ height: "300px", width: "100%" }} />;
}