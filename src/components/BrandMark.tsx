interface BrandMarkProps {
  size?: number;
  tone?: "brand" | "light";
}

/**
 * 平台标识：三根阴阳烛嵌入圆角方印，取「行情」意象。
 */
export function BrandMark({ size = 32, tone = "brand" }: BrandMarkProps) {
  const isLight = tone === "light";
  const boxFill = isLight ? "#f3f6f1" : "#0f4638";
  const upFill = isLight ? "#c7382c" : "#e9c97f";
  const downFill = isLight ? "#0f4638" : "#8fbcae";

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 40 40"
      role="img"
      aria-label="A 股数据平台标识"
      style={{ flex: "none", display: "block" }}
    >
      <rect x="0" y="0" width="40" height="40" rx="11" fill={boxFill} />
      <line x1="12" y1="21" x2="12" y2="31" stroke={upFill} strokeWidth="1.6" strokeLinecap="round" />
      <rect x="9.5" y="23" width="5" height="5.5" rx="1" fill={upFill} />
      <line x1="20" y1="9" x2="20" y2="29" stroke={downFill} strokeWidth="1.6" strokeLinecap="round" />
      <rect x="17.5" y="13" width="5" height="11" rx="1" fill={downFill} />
      <line x1="28" y1="14" x2="28" y2="24" stroke={upFill} strokeWidth="1.6" strokeLinecap="round" />
      <rect x="25.5" y="17" width="5" height="4.5" rx="1" fill={upFill} />
    </svg>
  );
}
