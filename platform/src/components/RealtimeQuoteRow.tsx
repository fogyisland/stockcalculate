"use client";
import { memo } from "react";
import Link from "next/link";
import { Popconfirm } from "antd";
import type { Quote } from "@/realtime-server/types";

interface Props {
  /** The watchlist code — always present so a row can render even before the
   *  first WS quote arrives. */
  code: string;
  /** Optional cached name from the add-stock Modal hit. Renders as `—` until
   *  the WS quote (which carries `name`) arrives. */
  nameFallback?: string;
  quote?: Quote;
  removing?: boolean;
  onRemove?: (code: string) => void;
}

const PLACEHOLDER = "—";

function fmtNum(v: number, digits = 2): string {
  return v.toFixed(digits);
}

function fmtVolume(v: number): string {
  if (v >= 100_000_000) return `${(v / 100_000_000).toFixed(2)}亿`;
  if (v >= 10_000) return `${(v / 10_000).toFixed(2)}万`;
  return String(Math.round(v));
}

function formatTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return PLACEHOLDER;
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

function RealtimeQuoteRowView({ code, nameFallback, quote, removing, onRemove }: Props) {
  const hasQuote = quote !== undefined;
  const hasValidPrev = quote !== undefined && quote.prev_close > 0;
  const change = hasValidPrev && quote ? quote.price - quote.prev_close : null;
  const changePct =
    change !== null && quote && quote.prev_close > 0
      ? (change / quote.prev_close) * 100
      : null;
  const isUp = change !== null && change > 0;
  const isDown = change !== null && change < 0;
  const toneClass = hasQuote ? (isUp ? "rt-up" : isDown ? "rt-down" : "rt-flat") : "";
  const name = (quote ? quote.name : undefined) ?? nameFallback ?? PLACEHOLDER;
  const timeStr = quote ? formatTime(quote.timestamp) : PLACEHOLDER;

  return (
    <tr className={hasQuote ? undefined : "rt-row-pending"}>
      <td className="rt-code">
        <Link href={`/data/${encodeURIComponent(code)}`} className="rt-code-link">
          {code}
        </Link>
      </td>
      <td className="rt-name" title={name}>
        <Link href={`/data/${encodeURIComponent(code)}`} style={{ textDecoration: "none" }}>
          {name}
        </Link>
      </td>
      <td className={`rt-num rt-price ${toneClass}`}>
        {quote ? fmtNum(quote.price, 2) : PLACEHOLDER}
      </td>
      <td className={`rt-num ${toneClass}`}>
        {quote && change !== null
          ? `${isUp ? "+" : ""}${fmtNum(change, 3)}`
          : PLACEHOLDER}
      </td>
      <td className={`rt-num ${toneClass}`}>
        {quote && changePct !== null
          ? `${isUp ? "+" : ""}${fmtNum(changePct, 2)}%`
          : PLACEHOLDER}
      </td>
      <td className="rt-num">{quote ? fmtVolume(quote.volume) : PLACEHOLDER}</td>
      <td className="rt-num">{quote ? fmtVolume(quote.amount) : PLACEHOLDER}</td>
      <td className="rt-num rt-time">{timeStr}</td>
      <td className="rt-action">
        {onRemove ? (
          <Popconfirm
            title={`确定从自选股移除 ${code} 吗？`}
            okText="移除"
            cancelText="取消"
            onConfirm={() => onRemove(code)}
          >
            <button
              type="button"
              className="rt-remove"
              aria-label={`移除 ${code}`}
              title="从自选股移除"
              disabled={removing}
            >
              ×
            </button>
          </Popconfirm>
        ) : null}
      </td>
    </tr>
  );
}

/** A WS update only re-renders rows whose own quote/name/callback changed. */
export const RealtimeQuoteRow = memo(RealtimeQuoteRowView);
