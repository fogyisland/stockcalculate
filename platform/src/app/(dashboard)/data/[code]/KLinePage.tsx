"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { Card, Space, Select, DatePicker, Button, Spin, Alert, Descriptions } from "antd";
import dayjs, { Dayjs } from "dayjs";

const ReactECharts = dynamic(() => import("echarts-for-react"), { ssr: false });

interface Stock {
  code: string;
  name: string;
  market: "SH" | "SZ" | "BJ";
  industry: string | null;
  list_date: string;
  status: string;
}

interface DailyBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  amount: number;
}

interface Props {
  stock: Stock;
  hasDaily: boolean;
}

function computeMA(bars: DailyBar[], window: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= window) sum -= bars[i - window].close;
    out.push(i >= window - 1 ? sum / window : null);
  }
  return out;
}

export function KLinePage({ stock, hasDaily }: Props) {
  const router = useRouter();
  const [bars, setBars] = useState<DailyBar[]>([]);
  const [loading, setLoading] = useState(false);
  const [adjust, setAdjust] = useState<"none" | "qfq" | "hfq">("none");
  const [range, setRange] = useState<[Dayjs, Dayjs]>([
    dayjs().subtract(1, "year"),
    dayjs()
  ]);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!hasDaily) return;
    let cancelled = false;
    setLoading(true);
    setNote(null);
    const params = new URLSearchParams({
      start: range[0].format("YYYY-MM-DD"),
      end: range[1].format("YYYY-MM-DD"),
      adjust
    });
    fetch(`/api/stocks/${stock.code}/daily?${params}`)
      .then(r => r.json())
      .then(data => {
        if (cancelled) return;
        setBars(data.bars || []);
        if (data.note) setNote(data.note);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [stock.code, hasDaily, range, adjust]);

  const option = useMemo(() => {
    const dates = bars.map(b => b.date);
    const candle = bars.map(b => [b.open, b.close, b.low, b.high]);
    const volume = bars.map((b, i) => ({
      value: b.volume,
      itemStyle: { color: b.close >= b.open ? "#cf1322" : "#3f8600" }
    }));
    const ma = (w: number) => computeMA(bars, w);

    return {
      title: { text: `${stock.name} (${stock.code})`, left: "center" },
      tooltip: { trigger: "axis", axisPointer: { type: "cross" } },
      legend: { data: ["K线", "MA5", "MA10", "MA20", "MA60"], top: 30 },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      grid: [
        { left: 60, right: 30, top: 80, height: "55%" },
        { left: 60, right: 30, top: "72%", height: "18%" }
      ],
      xAxis: [
        { type: "category", data: dates, scale: true, boundaryGap: false, axisLine: { onZero: false }, splitLine: { show: false }, min: "dataMin", max: "dataMax" },
        { type: "category", data: dates, gridIndex: 1, scale: true, boundaryGap: false, axisLine: { onZero: false }, axisTick: { show: false }, splitLine: { show: false }, min: "dataMin", max: "dataMax" }
      ],
      yAxis: [
        { scale: true, splitArea: { show: true } },
        { scale: true, gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, axisLine: { show: false }, axisTick: { show: false }, splitLine: { show: false } }
      ],
      dataZoom: [
        { type: "inside", xAxisIndex: [0, 1], start: 50, end: 100 },
        { show: true, xAxisIndex: [0, 1], type: "slider", bottom: 10, start: 50, end: 100 }
      ],
      series: [
        { name: "K线", type: "candlestick", data: candle },
        { name: "MA5", type: "line", data: ma(5), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "MA10", type: "line", data: ma(10), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "MA20", type: "line", data: ma(20), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "MA60", type: "line", data: ma(60), smooth: true, lineStyle: { width: 1 }, showSymbol: false },
        { name: "成交量", type: "bar", xAxisIndex: 1, yAxisIndex: 1, data: volume }
      ]
    };
  }, [bars, stock]);

  if (!hasDaily) {
    return (
      <Card title={`${stock.name} (${stock.code})`} extra={<Button onClick={() => router.push("/data")}>返回列表</Button>}>
        <Alert
          type="warning"
          showIcon
          message="暂无数据"
          description="该股票的日线数据尚未采集。请先在采集管理模块触发日线下载任务。"
        />
        <Descriptions style={{ marginTop: 16 }} column={2} size="small">
          <Descriptions.Item label="代码">{stock.code}</Descriptions.Item>
          <Descriptions.Item label="名称">{stock.name}</Descriptions.Item>
          <Descriptions.Item label="市场">{stock.market}</Descriptions.Item>
          <Descriptions.Item label="行业">{stock.industry ?? "-"}</Descriptions.Item>
          <Descriptions.Item label="上市日期">{stock.list_date}</Descriptions.Item>
          <Descriptions.Item label="状态">{stock.status}</Descriptions.Item>
        </Descriptions>
      </Card>
    );
  }

  return (
    <Card
      title={`${stock.name} (${stock.code})`}
      extra={
        <Space>
          <DatePicker.RangePicker
            value={range}
            onChange={v => v && v[0] && v[1] && setRange([v[0], v[1]])}
            allowClear={false}
          />
          <Select
            value={adjust}
            onChange={setAdjust}
            style={{ width: 120 }}
            options={[
              { value: "none", label: "不复权" },
              { value: "qfq", label: "前复权" },
              { value: "hfq", label: "后复权" }
            ]}
          />
          <Button onClick={() => router.push("/data")}>返回列表</Button>
        </Space>
      }
    >
      {note && <Alert type="info" showIcon message={note} style={{ marginBottom: 12 }} />}
      {loading ? (
        <div style={{ textAlign: "center", padding: 80 }}><Spin /></div>
      ) : (
        <ReactECharts option={option} style={{ height: 600 }} notMerge={true} lazyUpdate={true} />
      )}
    </Card>
  );
}
