interface Candle {
  open: number;
  high: number;
  low: number;
  close: number;
}

const CHART = {
  width: 480,
  height: 320,
  padX: 6,
  priceTop: 26,
  priceBottom: 222,
  volumeTop: 250,
  volumeBottom: 300
};

function buildCandles(): Candle[] {
  const candles: Candle[] = [];
  let price = 100;
  for (let index = 0; index < 36; index += 1) {
    const wave = Math.sin(index * 0.55) * 1.8 + Math.cos(index * 0.31) * 1.1;
    const open = price;
    const close = open + wave + 0.9 + (index % 7 === 0 ? -3.4 : 0) + (index > 24 ? 0.9 : 0);
    const high = Math.max(open, close) + 1.5 + (index % 3) * 0.35;
    const low = Math.min(open, close) - 1.3 - (index % 4) * 0.25;
    candles.push({ open, high, low, close });
    price = close;
  }
  return candles;
}

function movingAverage(candles: Candle[], window: number): number[] {
  return candles.map((_, index) => {
    const slice = candles.slice(Math.max(0, index - window + 1), index + 1);
    const sum = slice.reduce((acc, item) => acc + item.close, 0);
    return sum / slice.length;
  });
}

function buildLinePath(values: number[], scaleY: (value: number) => number, step: number): string {
  return values.map((value, index) => `${index === 0 ? "M" : "L"} ${index * step} ${scaleY(value).toFixed(2)}`).join(" ");
}

/**
 * 首页主视觉中的示意行情图：蜡烛 + 均线 + 成交量，全部由确定性数据生成，
 * 不依赖外部接口，保证首屏渲染即完整。
 */
export function ResearchCanvas() {
  const candles = buildCandles();
  const maValues = movingAverage(candles, 5);
  const lows = candles.map((item) => item.low);
  const highs = candles.map((item) => item.high);
  const minPrice = Math.min(...lows) - 1;
  const maxPrice = Math.max(...highs) + 1;
  const innerWidth = CHART.width - CHART.padX * 2;
  const step = innerWidth / candles.length;
  const scaleY = (value: number): number =>
    CHART.priceBottom - ((value - minPrice) / (maxPrice - minPrice)) * (CHART.priceBottom - CHART.priceTop);
  const maPath = buildLinePath(maValues, scaleY, step);
  const gridRows = [0, 1, 2, 3].map((row) => CHART.priceTop + (row / 3) * (CHART.priceBottom - CHART.priceTop));

  return (
    <svg
      viewBox={`0 0 ${CHART.width} ${CHART.height}`}
      className="board-chart"
      role="img"
      aria-label="日线行情与均线示意图"
    >
      {gridRows.map((y) => (
        <line key={y} x1={0} y1={y} x2={CHART.width} y2={y} stroke="#edf1ec" strokeWidth="1" />
      ))}
      <line
        x1={0}
        y1={CHART.volumeTop - 12}
        x2={CHART.width}
        y2={CHART.volumeTop - 12}
        stroke="#e3e9e2"
        strokeWidth="1"
      />

      <g transform={`translate(${CHART.padX}, 0)`}>
        {candles.map((candle, index) => {
          const isUp = candle.close >= candle.open;
          const color = isUp ? "#c7382c" : "#16805b";
          const x = index * step + step / 2;
          const bodyTop = scaleY(Math.max(candle.open, candle.close));
          const bodyBottom = scaleY(Math.min(candle.open, candle.close));
          const bodyHeight = Math.max(1.6, bodyBottom - bodyTop);
          const volumeHeight = 12 + ((index * 37) % 23);
          return (
            <g key={index}>
              <line
                x1={x}
                y1={scaleY(candle.high)}
                x2={x}
                y2={scaleY(candle.low)}
                stroke={color}
                strokeWidth="1"
              />
              <rect
                x={x - step * 0.28}
                y={bodyTop}
                width={step * 0.56}
                height={bodyHeight}
                fill={isUp ? "#c7382c" : "#16805b"}
                opacity={isUp ? 0.92 : 0.85}
                rx="0.8"
              />
              <rect
                x={x - step * 0.28}
                y={CHART.volumeBottom - volumeHeight}
                width={step * 0.56}
                height={volumeHeight}
                fill={color}
                opacity="0.24"
              />
            </g>
          );
        })}
        <path d={maPath} fill="none" stroke="#146b55" strokeWidth="2" strokeLinejoin="round" opacity="0.85" />
      </g>
    </svg>
  );
}
