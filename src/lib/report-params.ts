import type { ReportType } from "@/types/reports";

export interface StockResearchParams { type: "stock_research"; codes: string[] }
export interface ScreenerResultParams { type: "screener_result"; query: Record<string, unknown> }
export interface WatchlistSnapshotParams { type: "watchlist_snapshot"; ownerUserId?: string }
export interface MarketSummaryParams { type: "market_summary"; date?: string }

export type ValidatedReportParams =
  | StockResearchParams
  | ScreenerResultParams
  | WatchlistSnapshotParams
  | MarketSummaryParams;

const CODE_RE = /^[0-9]{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function validateReportParams(
  type: ReportType,
  raw: unknown,
): { ok: true; value: ValidatedReportParams } | { ok: false; field: string } {
  if (!raw || typeof raw !== "object") return { ok: false, field: "params" };
  const obj = raw as Record<string, unknown>;

  if (type === "stock_research") {
    const codes = obj.codes;
    if (!Array.isArray(codes) || codes.length === 0 || codes.length > 10) {
      return { ok: false, field: "codes" };
    }
    if (!codes.every(c => typeof c === "string" && CODE_RE.test(c))) {
      return { ok: false, field: "codes" };
    }
    return { ok: true, value: { type, codes } };
  }

  if (type === "screener_result") {
    const query = obj.query;
    if (!query || typeof query !== "object" || Array.isArray(query)) {
      return { ok: false, field: "query" };
    }
    return { ok: true, value: { type, query: query as Record<string, unknown> } };
  }

  if (type === "watchlist_snapshot") {
    const ownerUserId = obj.ownerUserId;
    if (ownerUserId !== undefined && typeof ownerUserId !== "string") {
      return { ok: false, field: "ownerUserId" };
    }
    return { ok: true, value: { type, ownerUserId: ownerUserId as string | undefined } };
  }

  if (type === "market_summary") {
    const date = obj.date;
    if (date !== undefined && (typeof date !== "string" || !DATE_RE.test(date))) {
      return { ok: false, field: "date" };
    }
    return { ok: true, value: { type, date: date as string | undefined } };
  }

  return { ok: false, field: "type" };
}
