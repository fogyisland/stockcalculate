// Phase 11 T8 — DTOs for the 7 prediction routes. Kept minimal: only the
// composite shapes that cross the API boundary as multi-field objects.
// Routes that return raw Prisma rows use the generated types directly.
//
// The Prisma models that back these routes (see prisma/schema.prisma):
//   Prediction, ModelArtifact, BacktestRun, FactorCatalog, DailyFactor.
//
// GC-4 (model stack): the API exposes LightGBM + LR rows only — neural /
// Transformer rows are filtered out by ``predClass`` (only "strong" |
// "mid" | "weak" are written, see scripts/factor_pipeline/predict.py).

export type PredClass = "strong" | "mid" | "weak";

export interface PredictionRow {
  tradeDate: string;
  code: string;
  predClass: PredClass;
  probaStrong: number;
  probaMid: number;
  probaWeak: number;
  modelVersion: string;
  topFeatures: string | null;
  createdAt: Date;
}

export interface ModelArtifactRow {
  version: string;
  trainStart: string;
  trainEnd: string;
  trainDate: string;
  accuracy: number | null;
  macroF1: number | null;
  featureImportance: string | null;
  artifactPath: string;
  isActive: number;
}

export interface BacktestRunRow {
  runId: string;
  startDate: string;
  endDate: string;
  modelVersion: string;
  totalReturn: number | null;
  sharpe: number | null;
  maxDrawdown: number | null;
  hitRate: number | null;
  detailPath: string | null;
}

export const FACTOR_DIMENSIONS = [
  "sentiment",
  "technical",
  "capital",
  "external",
  "a_share_specific",
] as const;

export type FactorDimension = (typeof FACTOR_DIMENSIONS)[number];