"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  Alert,
  App,
  Button,
  DatePicker,
  Descriptions,
  Empty,
  Select,
  Spin,
  Tag,
} from "antd";
import { ArrowLeftOutlined, CopyOutlined, LineChartOutlined, ReloadOutlined } from "@ant-design/icons";
import dayjs, { Dayjs } from "dayjs";
import { apiErrorMessage } from "@/lib/ui-errors";

const ReactECharts = dynamic(() => import("echarts-for-react"), {
  ssr: false,
  loading: () => (
    <div className="kline-chart-placeholder">
      <Spin />
    </div>
  ),
});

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

type AdjustMode = "none" | "qfq" | "hfq";

const MARKET_LABELS: Record<Stock["market"], string> = {
  SH: "上交所",
  SZ: "深交所",
  BJ: "北交所",
};

const ADJUST_LABELS: Record<AdjustMode, string> = {
  none: "不复权",
  qfq: "前复权",
  hfq: "后复权",
};

const ADJUST_OPTIONS: { value: AdjustMode; label: string }[] = [
  { value: "none", label: "不复权" },
  { value: "qfq", label: "前复权" },
  { value: "hfq", label: "后复权" },
];

const RANGE_PRESETS: { key: string; label: string; value: () => [Dayjs, Dayjs] }[] = [
  { key: "3m", label: "近 3 月", value: () => [dayjs().subtract(3, "month"), dayjs()] },
  { key: "6m", label: "近 6 月", value: () => [dayjs().subtract(6, "month"), dayjs()] },
  { key: "1y", label: "近 1 年", value: () => [dayjs().subtract(1, "year"), dayjs()] },
  { key: "3y", label: "近 3 年", value: () => [dayjs().subtract(3, "year"), dayjs()] },
];

function formatCompactAmount(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 100_000_000) return `${(value / 100_000_000).toFixed(2)}亿`;
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(2)}万`;
  return value.toFixed(0);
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

function formatPrice(value: number): string {
  return value.toFixed(2);
}

function toneClass(value: number): string {
  if (value > 0) return "text-up";
  if (value < 0) return "text-down";
  return "";
}

export function KLinePage({ stock, hasDaily }: Props) {
  const router = useRouter();
  const { message } = App.useApp();
  const [bars, setBars] = useState<DailyBar[]>([]);
  const [loading, setLoading] = useState(hasDaily);
  const [adjust, setAdjust] = useState<AdjustMode>("none");
  const [activePreset, setActivePreset] = useState<string | null>("1y");
  const [range, setRange] = useState<[Dayjs, Dayjs]>([
    dayjs().subtract(1, "year"),
    dayjs(),
  ]);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!hasDaily) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({
      start: range[0].format("YYYY-MM-DD"),
      end: range[1].format("YYYY-MM-DD"),
      adjust,
    });
    void (async () => {
      try {
        const response = await fetch(`/api/stocks/${stock.code}/daily?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          const payload = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(apiErrorMessage(payload.error, `HTTP ${response.status}`));
        }
        const data = (await response.json()) as { bars?: DailyBar[] };
        if (controller.signal.aborted) return;
        setBars(Array.isArray(data.bars) ? data.bars : []);
      } catch (err) {
        if (controller.signal.aborted) return;
        console.error("load daily bars failed:", err);
        setBars([]);
        setError(err instanceof Error ? err.message : "加载日线数据失败");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();
    return () => controller.abort();
  }, [stock.code, hasDaily, range, adjust, reloadKey]);

  const goBackToList = () => {
    const search = typeof window === "undefined" ? "" : window.location.search;
    router.push(`/data${search}`);
  };

  const summary = useMemo(() => {
    if (bars.length === 0) return null;
    const first = bars[0];
    const last = bars[bars.length - 1];
    const change = last.close - first.close;
    const changePct = first.close > 0 ? (change / first.close) * 100 : 0;
    let high = first.high;
    let low = first.low;
    for (const bar of bars) {
      if (bar.high > high) high = bar.high;
      if (bar.low < low) low = bar.low;
    }
    return {
      lastDate: last.date,
      lastClose: last.close,
      change,
      changePct,
      high,
      low,
    };
  }, [bars]);

  const option = useMemo(() => {
    const dates = bars.map((bar) => bar.date);
    const candle = bars.map((bar) => [bar.open, bar.close, bar.low, bar.high]);
    const volume = bars.map((bar) => ({
      value: bar.volume,
      itemStyle: { color: bar.close >= bar.open ? "#c7382c" : "#16805b" },
    }));
    const ma = (window: number) => computeMA(bars, window);
    const startZoom = bars.length > 160 ? 50 : 0;

    return {
      animationDuration: 300,
      tooltip: {
        trigger: "axis",
        axisPointer: { type: "cross", label: { backgroundColor: "#0f4638" } },
        backgroundColor: "rgba(255, 255, 255, 0.97)",
        borderColor: "#e1e7e0",
        padding: [10, 12],
        textStyle: { color: "#0c1f1a", fontSize: 12 },
        confine: true,
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [];
          const first = list[0] as { dataIndex?: number } | undefined;
          const idx = typeof first?.dataIndex === "number" ? first.dataIndex : -1;
          const bar = idx >= 0 ? bars[idx] : undefined;
          if (!bar) return "";
          const prevClose = idx > 0 ? bars[idx - 1].close : bar.open;
          const pct = prevClose > 0 ? ((bar.close - prevClose) / prevClose) * 100 : 0;
          const pctColor = pct > 0 ? "#c7382c" : pct < 0 ? "#16805b" : "#5a6a62";
          const pctSign = pct > 0 ? "+" : "";
          return [
            `<div style="font-family:var(--font-mono);min-width:170px;">`,
            `<div style="font-weight:700;margin-bottom:6px;border-bottom:1px solid #e1e7e0;padding-bottom:4px;display:flex;justify-content:space-between;gap:12px;">`,
            `<span>${bar.date}</span>`,
            `<span style="color:${pctColor};">${pctSign}${pct.toFixed(2)}%</span>`,
            `</div>`,
            `<div style="display:grid;grid-template-columns:1fr 1fr;gap:3px 14px;font-variant-numeric:tabular-nums;">`,
            `<span style="color:#5a6a62;">开盘</span><span style="text-align:right;">${bar.open.toFixed(2)}</span>`,
            `<span style="color:#5a6a62;">收盘</span><span style="text-align:right;font-weight:600;color:${pctColor};">${bar.close.toFixed(2)}</span>`,
            `<span style="color:#5a6a62;">最高</span><span style="text-align:right;">${bar.high.toFixed(2)}</span>`,
            `<span style="color:#5a6a62;">最低</span><span style="text-align:right;">${bar.low.toFixed(2)}</span>`,
            `<span style="color:#5a6a62;">成交量</span><span style="text-align:right;">${formatCompactAmount(bar.volume)}</span>`,
            `<span style="color:#5a6a62;">成交额</span><span style="text-align:right;">${formatCompactAmount(bar.amount)}</span>`,
            `</div></div>`,
          ].join("");
        },
      },
      legend: {
        data: ["MA5", "MA10", "MA20", "MA60"],
        top: 6,
        left: "center",
        icon: "roundRect",
        itemWidth: 12,
        itemHeight: 3,
        textStyle: { color: "#66766e", fontSize: 12 },
      },
      axisPointer: { link: [{ xAxisIndex: "all" }] },
      grid: [
        { left: 18, right: 18, top: 44, height: "54%", containLabel: true },
        { left: 18, right: 18, top: "72%", height: "16%", containLabel: true },
      ],
      xAxis: [
        {
          type: "category",
          data: dates,
          scale: true,
          boundaryGap: false,
          axisLine: { lineStyle: { color: "#d9e0d9" } },
          axisLabel: { color: "#66766e", fontSize: 11 },
          splitLine: { show: false },
          min: "dataMin",
          max: "dataMax",
        },
        {
          type: "category",
          data: dates,
          gridIndex: 1,
          scale: true,
          boundaryGap: false,
          axisLine: { lineStyle: { color: "#d9e0d9" } },
          axisTick: { show: false },
          axisLabel: { show: false },
          splitLine: { show: false },
          min: "dataMin",
          max: "dataMax",
        },
      ],
      yAxis: [
        {
          scale: true,
          splitArea: { show: false },
          axisLabel: { color: "#66766e", fontSize: 11 },
          splitLine: { lineStyle: { color: "#eef1ed" } },
        },
        {
          scale: true,
          gridIndex: 1,
          splitNumber: 2,
          axisLabel: { show: false },
          axisLine: { show: false },
          axisTick: { show: false },
          splitLine: { show: false },
        },
      ],
      dataZoom: [
        { type: "inside", xAxisIndex: [0, 1], start: startZoom, end: 100 },
        {
          show: true,
          xAxisIndex: [0, 1],
          type: "slider",
          bottom: 8,
          height: 18,
          start: startZoom,
          end: 100,
          borderColor: "#e1e7e0",
          fillerColor: "rgba(20, 107, 85, 0.12)",
          handleStyle: { color: "#146b55" },
          textStyle: { color: "#66766e", fontSize: 10 },
        },
      ],
      series: [
        {
          name: "K线",
          type: "candlestick",
          data: candle,
          itemStyle: {
            color: "#c7382c",
            color0: "#16805b",
            borderColor: "#c7382c",
            borderColor0: "#16805b",
          },
        },
        {
          name: "MA5",
          type: "line",
          data: ma(5),
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 1.2, color: "#c79a4b" },
        },
        {
          name: "MA10",
          type: "line",
          data: ma(10),
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 1.2, color: "#3d6a86" },
        },
        {
          name: "MA20",
          type: "line",
          data: ma(20),
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 1.2, color: "#8a5a9e" },
        },
        {
          name: "MA60",
          type: "line",
          data: ma(60),
          smooth: true,
          showSymbol: false,
          lineStyle: { width: 1.2, color: "#9aa7a0" },
        },
        {
          name: "成交量",
          type: "bar",
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: volume,
          barMaxWidth: 12,
        },
      ],
    };
  }, [bars]);

  const marketLabel = MARKET_LABELS[stock.market] ?? stock.market;

  return (
    <div className="page-stack">
      <div className="page-head">
        <div>
          <div className="stock-heading">
            <h1 className="page-title">{stock.name}</h1>
            <span className="stock-code">{stock.code}</span>
          </div>
          <div className="stock-tags">
            <Tag>{marketLabel}</Tag>
            {stock.industry ? <Tag>{stock.industry}</Tag> : null}
            <Tag color={stock.status === "在市" ? "green" : "default"}>{stock.status}</Tag>
            <span className="stock-meta">上市日期 {stock.list_date || "—"}</span>
          </div>
        </div>
        <div className="page-head-actions">
          <Button
            icon={<CopyOutlined />}
            onClick={() => {
              void navigator.clipboard?.writeText(stock.code).then(
                () => message.success(`已复制 ${stock.code}`),
                () => message.error("复制失败")
              );
            }}
          >
            复制代码
          </Button>
          <Link href={`/predictions/${encodeURIComponent(stock.code)}`}>
            <Button icon={<LineChartOutlined />}>预测详情</Button>
          </Link>
          <Button icon={<ArrowLeftOutlined />} onClick={goBackToList}>
            返回列表
          </Button>
        </div>
      </div>

      {!hasDaily ? (
        <section className="panel">
          <Alert
            type="warning"
            showIcon
            message="暂无日线数据"
            description="该股票的日线数据尚未采集，可前往采集管理触发日线下载任务，完成后刷新本页查看。"
          />
          <Descriptions
            className="stock-desc"
            column={{ xs: 1, sm: 2, md: 3 }}
            size="small"
            style={{ marginTop: 16 }}
          >
            <Descriptions.Item label="代码">{stock.code}</Descriptions.Item>
            <Descriptions.Item label="名称">{stock.name}</Descriptions.Item>
            <Descriptions.Item label="市场">{marketLabel}</Descriptions.Item>
            <Descriptions.Item label="行业">{stock.industry ?? "—"}</Descriptions.Item>
            <Descriptions.Item label="上市日期">{stock.list_date || "—"}</Descriptions.Item>
            <Descriptions.Item label="状态">{stock.status}</Descriptions.Item>
          </Descriptions>
        </section>
      ) : (
        <>
          {summary ? (
            <div className="summary-grid">
              <div className="summary-cell">
                <div className="summary-label">最新收盘</div>
                <div className="summary-value">{formatPrice(summary.lastClose)}</div>
                <div className="summary-sub">{summary.lastDate}</div>
              </div>
              <div className="summary-cell">
                <div className="summary-label">区间涨跌</div>
                <div className={`summary-value ${toneClass(summary.change)}`}>
                  {summary.change > 0 ? "+" : ""}
                  {formatPrice(summary.change)}
                </div>
                <div className={`summary-sub ${toneClass(summary.changePct)}`}>
                  {summary.changePct > 0 ? "+" : ""}
                  {summary.changePct.toFixed(2)}%
                </div>
              </div>
              <div className="summary-cell">
                <div className="summary-label">区间最高</div>
                <div className="summary-value">{formatPrice(summary.high)}</div>
                <div className="summary-sub">共 {bars.length} 个交易日</div>
              </div>
              <div className="summary-cell">
                <div className="summary-label">区间最低</div>
                <div className="summary-value">{formatPrice(summary.low)}</div>
                <div className="summary-sub">{ADJUST_LABELS[adjust]}</div>
              </div>
            </div>
          ) : null}

          <section className="panel kline-panel">
            <div className="panel-head kline-toolbar">
              <div>
                <h2 className="panel-title">K 线走势</h2>
                <p className="panel-hint kline-hint">
                  红涨绿跌，均线为简单移动平均；可拖动底部滑块缩放区间。
                </p>
              </div>
              <div className="filter-bar">
                <div className="kline-range-pills" role="group" aria-label="快捷时间区间">
                  {RANGE_PRESETS.map((preset) => (
                    <button
                      key={preset.key}
                      type="button"
                      className={`kline-range-pill${activePreset === preset.key ? " is-active" : ""}`}
                      onClick={() => {
                        setActivePreset(preset.key);
                        setRange(preset.value());
                      }}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <DatePicker.RangePicker
                  value={range}
                  onChange={(value) => {
                    if (value && value[0] && value[1]) {
                      setActivePreset(null);
                      setRange([value[0], value[1]]);
                    }
                  }}
                  allowClear={false}
                  presets={RANGE_PRESETS}
                  disabledDate={(current) => current.isAfter(dayjs(), "day")}
                />
                <Select
                  value={adjust}
                  onChange={setAdjust}
                  style={{ width: 112 }}
                  options={ADJUST_OPTIONS}
                  aria-label="复权方式"
                />
                <Button
                  icon={<ReloadOutlined />}
                  loading={loading}
                  onClick={() => setReloadKey((value) => value + 1)}
                >
                  刷新
                </Button>
              </div>
            </div>

            {error ? (
              <Alert
                type="error"
                showIcon
                message="K 线数据加载失败"
                description={error}
                style={{ marginBottom: 12 }}
                action={
                  <Button size="small" onClick={() => setReloadKey((value) => value + 1)}>
                    重试
                  </Button>
                }
              />
            ) : null}

            <Spin spinning={loading}>
              <div className="kline-chart-wrap">
                {bars.length > 0 ? (
                  <div
                    className="kline-chart"
                    role="img"
                    aria-label={`${stock.name}（${stock.code}）K 线走势图，${ADJUST_LABELS[adjust]}，共 ${bars.length} 个交易日，区间 ${bars[0].date} 至 ${bars[bars.length - 1].date}`}
                  >
                    <ReactECharts
                      option={option}
                      className="kline-chart"
                      style={{ height: "100%", width: "100%" }}
                      notMerge
                      lazyUpdate
                    />
                  </div>
                ) : !loading && !error ? (
                  <Empty description="所选区间暂无日线数据" style={{ padding: "70px 0" }} />
                ) : (
                  <div className="kline-chart-placeholder" />
                )}
              </div>
            </Spin>
          </section>
        </>
      )}
    </div>
  );
}
