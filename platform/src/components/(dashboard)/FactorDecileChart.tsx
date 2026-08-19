"use client";
import dynamic from "next/dynamic";
import { useMemo } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

export default function FactorDecileChart({
  deciles,
  longShortCumRet,
}: {
  deciles: { decile: number; cumRet: number }[];
  longShortCumRet: number;
}) {
  const option = useMemo(() => ({
    title: { text: `Long-Short cumRet: ${(longShortCumRet * 100).toFixed(2)}%`, left: "center" },
    tooltip: { trigger: "axis" },
    grid: { left: 50, right: 20, top: 50, bottom: 40 },
    xAxis: { type: "category", data: deciles.map(d => `D${d.decile}`) },
    yAxis: { type: "value", name: "Cum return" },
    series: [{
      type: "bar",
      data: deciles.map(d => ({
        value: +(d.cumRet * 100).toFixed(2),
        itemStyle: { color: d.decile === 10 ? "#cf1322" : d.decile === 1 ? "#389e0d" : "#1677ff" },
      })),
    }],
  }), [deciles, longShortCumRet]);
  return <ReactECharts option={option} style={{ height: "300px", width: "100%" }} />;
}