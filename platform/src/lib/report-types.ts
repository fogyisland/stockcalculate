export const REPORT_TYPES = [
  "stock_research",
  "screener_result",
  "watchlist_snapshot",
  "market_summary",
] as const;

export const REPORT_TYPE_LABEL: Record<string, string> = {
  stock_research: "个股研究",
  screener_result: "选股结果",
  watchlist_snapshot: "自选股快照",
  market_summary: "市场摘要",
};

export const REPORT_TYPE_EXT: Record<string, string> = {
  stock_research: "pdf",
  screener_result: "csv",
  watchlist_snapshot: "csv",
  market_summary: "pdf",
};

export const REPORT_TYPE_MIME: Record<string, string> = {
  pdf: "application/pdf",
  csv: "text/csv; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
