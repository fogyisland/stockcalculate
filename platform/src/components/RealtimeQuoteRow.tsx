"use client";
import type { Quote } from "@/realtime-server/types";

interface Props {
  /** The watchlist code — always present so a row can render even before the
   *  first WS quote arrives. */
  code: string;
  /** Optional cached name from the add-stock Modal hit. Renders as `—` until
   *  the WS quote (which carries `name`) arrives. */
  nameFallback?: string;
  quote?: Quote;
  onRemove?: () => void;
}

const PLACEHOLDER = "—";

function fmtNum(v: number, digits = 2): string {
  return v.toFixed(digits);
}

function fmtVolume(v: number): string {
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(2)}亿`;
  if (v >= 10_000) return `${(v / 10_000).toFixed(2)}万`;
  return String(v);
}

export function RealtimeQuoteRow({ code, nameFallback, quote, onRemove }: Props) {
  const hasQuote = Boolean(quote);
  const change = hasQuote ? quote!.price - quote!.prev_close : 0;
  const changePct = hasQuote ? (change / quote!.prev_close) * 100 : 0;
  const isUp = change > 0;
  const isDown = change < 0;
  const color = hasQuote ? (isUp ? "#cf1322" : isDown ? "#389e0d" : undefined) : undefined;
  const ts = hasQuote ? new Date(quote!.timestamp) : null;
  const timeStr = ts
    ? `${String(ts.getHours()).padStart(2, "0")}:${String(ts.getMinutes()).padStart(2, "0")}:${String(ts.getSeconds()).padStart(2, "0")}`
    : PLACEHOLDER;

  return (
    <tr style={{ opacity: hasQuote ? 1 : 0.5 }}>
      <td style={{ padding: "6px 8px" }}>{code}</td>
      <td style={{ padding: "6px 8px" }}>{hasQuote ? quote!.name : nameFallback ?? PLACEHOLDER}</td>
      <td style={{ padding: "6px 8px", textAlign: "right", color, fontWeight: 600 }}>
        {hasQuote ? fmtNum(quote!.price, 2) : PLACEHOLDER}
      </td>
      <td style={{ padding: "6px 8px", textAlign: "right", color }}>
        {hasQuote ? `${isUp ? "+" : ""}${fmtNum(change, 3)}` : PLACEHOLDER}
      </td>
      <td style={{ padding: "6px 8px", textAlign: "right", color }}>
        {hasQuote ? `${isUp ? "+" : ""}${fmtNum(changePct, 2)}%` : PLACEHOLDER}
      </td>
      <td style={{ padding: "6px 8px", textAlign: "right" }}>{hasQuote ? fmtVolume(quote!.volume) : PLACEHOLDER}</td>
      <td style={{ padding: "6px 8px", textAlign: "right" }}>{hasQuote ? fmtVolume(quote!.amount) : PLACEHOLDER}</td>
      <td style={{ padding: "6px 8px", textAlign: "right", color: "#999" }}>{timeStr}</td>
      <td style={{ padding: "6px 8px", textAlign: "center" }}>
        {onRemove ? (
          <a onClick={onRemove} style={{ color: "#999", cursor: "pointer" }}>
            ×
          </a>
        ) : null}
      </td>
    </tr>
  );
}