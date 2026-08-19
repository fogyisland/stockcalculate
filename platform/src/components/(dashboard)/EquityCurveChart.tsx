"use client";
import dynamic from "next/dynamic";
import type { EquityPoint } from "@/lib/backtest-types";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function EquityCurveChart({ points }: { points: EquityPoint[] }) {
  const option = {
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: points.map((p) => p.date) },
    yAxis: { type: "value" },
    series: [
      {
        type: "line",
        data: points.map((p) => p.cumRet),
        smooth: false,
        showSymbol: false,
        lineStyle: { width: 2 },
      },
    ],
  };
  return (
    <ReactECharts
      option={option}
      style={{ height: 400 }}
      notMerge={true}
      lazyUpdate={true}
    />
  );
}