"use client";

interface Props {
  /** Six lines from bottom (初) to top (上); 1=yang, 0=yin. */
  lines: number[];
  /** Moving line position 1-6 (初=1, 上=6). Highlighted red. */
  moving?: number;
  width?: number;
  height?: number;
}

export function HexagramSvg({
  lines,
  moving,
  width = 60,
  height = 90,
}: Props) {
  // SVG paints top-down, so render the top line first.
  const ordered = [...lines].reverse(); // [上, 五, 四, 三, 二, 初]
  return (
    <svg width={width} height={height} viewBox="0 0 60 90">
      {ordered.map((isYang, i) => {
        const yPos = i * 15 + 5;
        const actualLinePos = 6 - i; // 上=6, ..., 初=1
        const isMoving = moving === actualLinePos;
        const stroke = isMoving ? "red" : "#000";
        const strokeWidth = isMoving ? 3 : 2;
        return isYang ? (
          <line
            key={i}
            x1={5}
            y1={yPos}
            x2={55}
            y2={yPos}
            stroke={stroke}
            strokeWidth={strokeWidth}
          />
        ) : (
          <g key={i}>
            <line
              x1={5}
              y1={yPos}
              x2={25}
              y2={yPos}
              stroke={stroke}
              strokeWidth={strokeWidth}
            />
            <line
              x1={35}
              y1={yPos}
              x2={55}
              y2={yPos}
              stroke={stroke}
              strokeWidth={strokeWidth}
            />
          </g>
        );
      })}
    </svg>
  );
}