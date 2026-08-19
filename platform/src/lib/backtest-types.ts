export interface BacktestRunRow {
  runId: string;
  strategy: string;
  startDate: string;
  endDate: string;
  modelVersion: string;
  totalReturn: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  hitRate: number | null;
  winRate: number | null;
  tradeCount: number;
  createdAt: string;
}

export interface TradeRow {
  tradeDate: string;
  code: string;
  side: number;          // +1 long, -1 short
  ret: number;
  probaStrong: number | null;
}

export interface EquityPoint {
  date: string;
  cumRet: number;
  drawdown: number;       // <= 0
}

export interface BacktestDetailResponse {
  run: BacktestRunRow & { detailPath: string };
  trades: TradeRow[];
  decisionDates: number;
  isSingleDay: boolean;
}

export interface BacktestListResponse {
  runs: BacktestRunRow[];
  total: number;
  page: number;
  limit: number;
}
