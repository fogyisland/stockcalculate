export type ReportType =
  | "stock_research"
  | "screener_result"
  | "watchlist_snapshot"
  | "market_summary";

export type ReportStatus = "pending" | "running" | "done" | "failed";

export interface ReportSummary {
  id: number;
  type: ReportType;
  status: ReportStatus;
  scheduledCron: string | null;
  artifactSize: number | null;
  artifactMime: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  createdBy: { id: number; username: string } | null;
}

export interface ReportSummaryWithParams extends ReportSummary {
  params: unknown;
}
