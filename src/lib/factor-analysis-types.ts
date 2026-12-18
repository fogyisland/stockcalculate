// Phase 7 — slim DTOs for factor analysis API routes. Pure types.

export interface FactorCatalogRow {
  factorName: string;
  dimension: string;
  formula: string | null;
  source: string | null;
  enabled: number;
  createdAt: string;
}

export interface FactorIcIrRow {
  factorName: string;
  icMean: number;
  icStd: number;
  ir: number;
  nDays: number;
}

export interface FactorAnalysisRunRow {
  runId: string;
  endDate: string;
  lookback: number;
  status: string;
  createdAt: string;       // DB column createdAt; DTO alias for display
  finishedAt: string | null;
  userId: number | null;
  error: string | null;
}

export interface FactorAnalysisRunDetail extends FactorAnalysisRunRow {
  resultsJson: string | null;
}

export interface FactorAnalysisListResponse {
  runs: FactorAnalysisRunRow[];
  pagination: {
    page: number;
    pageSize: number;
    total: number;
  };
}

export interface FactorAnalysisTriggerResponse {
  jobId: number;
  status: string;
}

export interface FactorDecileRow {
  decile: number;
  meanDailyRet: number;
  cumRet: number;
}

export interface FactorDetailResponse {
  factorName: string;
  dimension: string;
  formula: string | null;
  icSeries: { date: string; ic: number | null }[];
  deciles: FactorDecileRow[];
  longShortCumRet: number;
  coverage: {
    avgPct: number;
    minPct: number;
    maxPct: number;
    daysObserved: number;
  };
  endDate: string;
  lookback: number;
}
