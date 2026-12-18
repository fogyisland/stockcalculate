"use client";
import dynamic from "next/dynamic";
import type { EquityPoint } from "@/lib/backtest-types";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function DrawdownChart({ points }: { points: EquityPoint[] }) {
  const option = {
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: points.map((p) => p.date) },
    yAxis: { type: "value", max: 0 },
    series: [
      {
        type: "line",
        data: points.map((p) => p.drawdown),
        smooth: false,
        showSymbol: false,
        areaStyle: { opacity: 0.4 },
        lineStyle: { width: 2 },
      },
    ],
  };
  return (
    <ReactECharts
      option={option}
      style={{ height: 300 }}
      notMerge={true}
      lazyUpdate={true}
    />
  );
}