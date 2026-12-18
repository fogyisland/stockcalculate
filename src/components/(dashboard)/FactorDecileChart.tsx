"use client";
import { useMemo } from "react";
import { ResponsiveChart } from "@/components/ResponsiveChart";

export default function FactorDecileChart({
  deciles,
  longShortCumRet,
}: {
  deciles: { decile: number; cumRet: number }[];
  longShortCumRet: number;
}) {
  const option = useMemo(() => ({
    title: { text: `多空累计收益: ${(longShortCumRet * 100).toFixed(2)}%`, left: "center" },
    tooltip: { trigger: "axis" },
    grid: { left: 50, right: 20, top: 50, bottom: 40 },
    xAxis: { type: "category", data: deciles.map(d => `D${d.decile}`) },
    yAxis: { type: "value", name: "累计收益 (%)" },
    series: [{
      type: "bar",
      data: deciles.map(d => ({
        value: +(d.cumRet * 100).toFixed(2),
        itemStyle: { color: d.decile === 10 ? "#c7382c" : d.decile === 1 ? "#16805b" : "#146b55" },
      })),
    }],
  }), [deciles, longShortCumRet]);
  return <ResponsiveChart option={option} style={{ height: "300px", width: "100%" }} />;
}