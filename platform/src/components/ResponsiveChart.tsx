"use client";
import dynamic from "next/dynamic";
import { useEffect, useRef } from "react";
import type { CSSProperties } from "react";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

interface EChartsInstance {
  resize: () => void;
}

export function ResponsiveChart({
  option,
  style,
  onEvents,
}: {
  option: Record<string, unknown>;
  style?: CSSProperties;
  onEvents?: Record<string, (params: never) => void>;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsInstance | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      try {
        chartRef.current?.resize();
      } catch {
        // ignore if chart not yet mounted
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={containerRef} style={{ width: "100%" }}>
      <ReactECharts
        option={option}
        style={style}
        onEvents={onEvents}
        onChartReady={(inst: unknown) => {
          chartRef.current = inst as EChartsInstance;
        }}
      />
    </div>
  );
}
